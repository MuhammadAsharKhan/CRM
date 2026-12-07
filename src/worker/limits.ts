// Per-workspace free-plan caps and the deployment-wide kill switch.
//
// The CRM has no paid tier: every workspace must fit inside the Cloudflare and
// Firebase free allowances, and one busy workspace must not be able to starve the
// others. The caps below are the product's numbers; `PLATFORM_BUDGET` is the
// platform's. Nothing here is enforced on the client — the UI only mirrors what
// these functions decide, and every response carries the limit and the reset time
// so a person can act on it.

import type { Context, MiddlewareHandler } from 'hono'

import type { Usage, UsageMeter } from '../shared/types'
import type { AppContext } from './env'

const MB = 1024 * 1024
const GB = 1024 * MB
const DAY_MS = 86_400_000

/** What one free workspace may hold or spend. */
export const FREE_LIMITS = {
  /** Contacts + companies + deals together. */
  records: 10_000,
  /** Active memberships, owner included. */
  members: 5,
  /** Tracked file uploads (attachments and avatars). */
  storageBytes: 500 * MB,
  /** One upload, unchanged from the original file rule. */
  fileBytes: 10 * MB,
  avatarBytes: 4 * MB,
  aiCallsPerDay: 50,
  emailsPerDay: 100,
  importRows: 2_000,
  webhooks: 5,
} as const

/**
 * Daily ceilings for the whole deployment, set just under the free tier so the
 * service degrades on purpose instead of hitting Cloudflare's hard wall:
 * Workers 100k requests/day, D1 100k row writes/day, Workers AI 10k Neurons/day.
 */
export const PLATFORM_BUDGET = {
  requestsPerDay: 90_000,
  writesPerDay: 90_000,
  neuronsPerDay: 9_500,
} as const

/**
 * R2's free allowance for the whole account: 10 GB stored, 1M Class A
 * operations (puts and deletes) and 10M Class B operations (reads) a month.
 * The caps sit a little under each number so the deployment refuses the write or
 * the download that would cross the line, instead of being billed for it.
 */
export const R2_BUDGET = {
  storageBytes: 9 * GB,
  classAPerMonth: 800_000,
  classBPerMonth: 8_000_000,
} as const

/**
 * A draft is billed in Neurons by token count, which the binding does not report
 * back. A short 8B-model completion costs well under this; using a fixed estimate
 * keeps the kill switch predictable and errs towards pausing early.
 */
export const NEURONS_PER_AI_CALL = 50

/** Sampling divisor for reads: one counter write per this many GETs. */
const READ_SAMPLE = 20

export type UsageMetric = 'requests' | 'writes' | 'reads' | 'r2_bytes' | 'ai_calls' | 'emails'

/** UTC day key, matching Workers AI's and the platform's daily reset. */
export function utcDay(at = Date.now()): string {
  return new Date(at).toISOString().slice(0, 10)
}

/** UTC month key: R2's free allowance resets on the 1st, not daily. */
export function utcMonth(at = Date.now()): string {
  return new Date(at).toISOString().slice(0, 7)
}

/** The next 00:00 UTC on the 1st of the following month, as a timestamp. */
function nextMonthAt(at = Date.now()): number {
  const date = new Date(at)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

/** The next 00:00 UTC, as a timestamp. */
function nextResetAt(at = Date.now()): number {
  const start = Math.floor(at / DAY_MS) * DAY_MS
  return start + DAY_MS
}

/** Seconds a client should wait before retrying, rounded up. */
function retryAfterSeconds(at = Date.now()): string {
  return String(Math.max(1, Math.ceil((nextResetAt(at) - at) / 1000)))
}

/**
 * Adds to one or more counters. A single statement per metric in one batch, so a
 * mutation costs one round trip no matter how many meters it feeds.
 */
export async function bumpUsage(db: D1Database, workspaceId: string, changes: Partial<Record<UsageMetric, number>>, at = Date.now()): Promise<void> {
  const day = utcDay(at)
  const entries = Object.entries(changes).filter(([, by]) => Number(by) > 0)
  if (!entries.length) return
  // The EXISTS guard keeps accounting out of a deleted workspace: the write for
  // the request that deleted it runs after the row is gone, and the foreign key
  // would otherwise refuse it.
  await db.batch(
    entries.map(([metric, by]) =>
      db
        .prepare(
          `INSERT INTO usage_counters (workspace_id, period, metric, count)
           SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ?1)
           ON CONFLICT(workspace_id, period, metric) DO UPDATE SET count = count + excluded.count`,
        )
        .bind(workspaceId, day, metric, Math.round(Number(by))),
    ),
  )
}

/** Contacts + companies + deals in one workspace. */
export async function recordCount(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM contacts WHERE workspace_id = ? AND deleted_at IS NULL)
            + (SELECT COUNT(*) FROM companies WHERE workspace_id = ? AND deleted_at IS NULL)
            + (SELECT COUNT(*) FROM deals WHERE workspace_id = ? AND deleted_at IS NULL) AS n`,
    )
    .bind(workspaceId, workspaceId, workspaceId)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

/**
 * Bytes of file storage in one workspace: attachments from the files table plus
 * contact avatars, which live in R2 without a files row and carry their size on
 * the contact so replacing one returns the old bytes.
 */
export async function storageBytes(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(size), 0) FROM files WHERE workspace_id = ?)
            + (SELECT COALESCE(SUM(avatar_bytes), 0) FROM contacts WHERE workspace_id = ?) AS n`,
    )
    .bind(workspaceId, workspaceId)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

/** Bytes stored in R2 for the whole deployment: the free allowance is account-wide. */
export async function r2StoredBytes(db: D1Database): Promise<number> {
  // R2's free allowance is billed per account, so this total sums every
  // workspace's bytes on purpose. It reads sizes only, never record contents.
  const row = await db
    .prepare(
      // tenant-global: account-wide R2 storage total for the free-allowance cap.
      `SELECT (SELECT COALESCE(SUM(size), 0) FROM files)
            + (SELECT COALESCE(SUM(avatar_bytes), 0) FROM contacts) AS n`,
    )
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

export type R2Metric = 'r2_writes' | 'r2_reads'

/** Class A (puts, deletes) or Class B (reads) operations this month, everywhere. */
export async function r2OpsThisMonth(db: D1Database, metric: R2Metric, at = Date.now()): Promise<number> {
  const row = await db
    .prepare(`SELECT COALESCE(SUM(count), 0) AS n FROM r2_ops WHERE period = ? AND metric = ?`)
    .bind(utcMonth(at), metric)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

/** Records one billable R2 operation for this workspace and month. */
export async function bumpR2Ops(db: D1Database, workspaceId: string, metric: R2Metric, by = 1, at = Date.now()): Promise<void> {
  if (by <= 0) return
  await db
    .prepare(
      `INSERT INTO r2_ops (workspace_id, period, metric, count) VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id, period, metric) DO UPDATE SET count = count + excluded.count`,
    )
    .bind(workspaceId, utcMonth(at), metric, Math.round(by))
    .run()
}

/**
 * The R2 refusal: 429 with the first of next month, so a client knows this is a
 * monthly allowance rather than a bug.
 */
export function r2Limit(c: Context<AppContext>, input: { metric: string; limit: number; used: number; message: string }) {
  const resetsAt = nextMonthAt()
  c.header('Cache-Control', 'private, no-store')
  c.header('Retry-After', String(Math.max(1, Math.ceil((resetsAt - Date.now()) / 1000))))
  return c.json(
    { error: 'plan_limit' as const, message: input.message, metric: input.metric, limit: input.limit, used: input.used, resetsAt },
    429,
  )
}

/**
 * Refuses work that would take the deployment past R2's free allowance. Checked
 * before the object is touched, so a refused upload writes nothing.
 */
export async function r2Capacity(
  c: Context<AppContext>,
  db: D1Database,
  need: { bytes?: number; ops?: R2Metric },
): Promise<Response | null> {
  if (need.ops) {
    const limit = need.ops === 'r2_writes' ? R2_BUDGET.classAPerMonth : R2_BUDGET.classBPerMonth
    const used = await r2OpsThisMonth(db, need.ops)
    if (used >= limit) {
      return r2Limit(c, {
        metric: need.ops,
        limit,
        used,
        message: `File storage is at its free-plan ${need.ops === 'r2_writes' ? 'upload' : 'download'} allowance for this month (${used.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')}). It resets on the 1st.`,
      })
    }
  }
  if (need.bytes) {
    const used = await r2StoredBytes(db)
    if (used + need.bytes > R2_BUDGET.storageBytes) {
      return r2Limit(c, {
        metric: 'r2_storage',
        limit: R2_BUDGET.storageBytes,
        used,
        message: `File storage is at its ${formatBytes(R2_BUDGET.storageBytes)} free-plan ceiling (${formatBytes(used)} used). Delete a file to make room.`,
      })
    }
  }
  return null
}

/** Active memberships, owner included. */
export async function memberCount(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND status = 'active'`)
    .bind(workspaceId)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

/**
 * Claims one unit of a daily quota. The UPDATE is guarded, so the counter can
 * never pass `limit` even when two requests arrive together; false means the
 * quota is spent.
 */
export async function claimDaily(db: D1Database, workspaceId: string, metric: UsageMetric, limit: number, at = Date.now()): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO usage_counters (workspace_id, period, metric, count) VALUES (?, ?, ?, 1)
       ON CONFLICT(workspace_id, period, metric) DO UPDATE SET count = count + 1 WHERE count < ?`,
    )
    .bind(workspaceId, utcDay(at), metric, limit)
    .run()
  return Number(result.meta.changes) > 0
}

/** Gives a claimed unit back when the work it was claimed for failed. */
export async function refundDaily(db: D1Database, workspaceId: string, metric: UsageMetric, at = Date.now()): Promise<void> {
  await db
    .prepare(`UPDATE usage_counters SET count = MAX(count - 1, 0) WHERE workspace_id = ? AND period = ? AND metric = ?`)
    .bind(workspaceId, utcDay(at), metric)
    .run()
}

export interface PlatformStatus {
  degraded: boolean
  resetAt: number
}

/**
 * Sums today's counters across every workspace and decides whether expensive
 * work should pause. One indexed aggregate read, so it can run before each
 * expensive operation without caching or staleness.
 */
export async function platformStatus(db: D1Database, at = Date.now()): Promise<PlatformStatus> {
  const rows = await db
    .prepare(`SELECT metric, COALESCE(SUM(count), 0) AS n FROM usage_counters WHERE period = ? GROUP BY metric`)
    .bind(utcDay(at))
    .all<{ metric: string; n: number }>()
  const totals = new Map(rows.results.map((row) => [row.metric, Number(row.n)]))
  const requests = totals.get('requests') ?? 0
  const writes = totals.get('writes') ?? 0
  const neurons = (totals.get('ai_calls') ?? 0) * NEURONS_PER_AI_CALL
  return {
    degraded: requests >= PLATFORM_BUDGET.requestsPerDay || writes >= PLATFORM_BUDGET.writesPerDay || neurons >= PLATFORM_BUDGET.neuronsPerDay,
    resetAt: nextResetAt(at),
  }
}

/**
 * The one shape a cap returns: `{ error: 'plan_limit', limit, used, resetsAt }`.
 * 402 for capacity (space, seats), 429 for a daily allowance.
 */
export function planLimit(
  c: Context<AppContext>,
  input: { metric: string; limit: number; used: number; message: string; status?: 402 | 429 },
) {
  const status = input.status ?? 402
  c.header('Cache-Control', 'private, no-store')
  if (status === 429) c.header('Retry-After', retryAfterSeconds())
  return c.json(
    { error: 'plan_limit' as const, message: input.message, metric: input.metric, limit: input.limit, used: input.used, resetsAt: nextResetAt() },
    status,
  )
}

/** Pauses expensive work while the deployment is near a platform limit. */
export function serviceBusy(c: Context<AppContext>, status: PlatformStatus) {
  c.header('Cache-Control', 'private, no-store')
  c.header('Retry-After', retryAfterSeconds())
  return c.json(
    {
      error: 'service_busy' as const,
      message: 'The service is at its free-plan capacity for expensive work today. Try again after 00:00 UTC.',
      resetsAt: status.resetAt,
    },
    503,
  )
}

/** The Settings → Usage snapshot. */
export async function usageSnapshot(db: D1Database, workspaceId: string): Promise<Usage> {
  const at = Date.now()
  const [records, storage, members, ai, emails, webhooks, platform] = await Promise.all([
    recordCount(db, workspaceId),
    storageBytes(db, workspaceId),
    memberCount(db, workspaceId),
    db
      .prepare(`SELECT count FROM ai_usage WHERE workspace_id = ? AND day = ?`)
      .bind(workspaceId, utcDay(at))
      .first<{ count: number }>(),
    db
      .prepare(`SELECT count FROM usage_counters WHERE workspace_id = ? AND period = ? AND metric = 'emails'`)
      .bind(workspaceId, utcDay(at))
      .first<{ count: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM webhooks WHERE workspace_id = ?`).bind(workspaceId).first<{ n: number }>(),
    platformStatus(db, at),
  ])
  const meter = (used: number, limit: number, unit: UsageMeter['unit'] = 'count'): UsageMeter => ({ used, limit, unit })

  return {
    day: utcDay(at),
    resetsAt: nextResetAt(at),
    degraded: platform.degraded,
    records: meter(records, FREE_LIMITS.records),
    storage: meter(storage, FREE_LIMITS.storageBytes, 'bytes'),
    members: meter(members, FREE_LIMITS.members),
    aiCalls: meter(Number(ai?.count ?? 0), FREE_LIMITS.aiCallsPerDay),
    emails: meter(Number(emails?.count ?? 0), FREE_LIMITS.emailsPerDay),
    webhooks: meter(Number(webhooks?.n ?? 0), FREE_LIMITS.webhooks),
  }
}

/**
 * Counts the request, and the write it performed, after a successful mutation.
 * Reads are sampled one in twenty (and the sample stands for twenty requests), so
 * the counter costs a fraction of the traffic it measures. Demo traffic is not
 * counted: it is one shared workspace the product advertises as free to browse.
 */
export const trackUsage: MiddlewareHandler<AppContext> = async (c, next) => {
  await next()
  try {
    const workspace = c.get('workspace')
    if (!workspace || workspace.demoMode) return
    if (c.res.status >= 400) return

    const method = c.req.method
    if (method === 'GET' || method === 'HEAD') {
      if (Math.random() >= 1 / READ_SAMPLE) return
      await bumpUsage(c.get('db'), workspace.id, { requests: READ_SAMPLE, reads: 1 })
      return
    }
    await bumpUsage(c.get('db'), workspace.id, { requests: 1, writes: 1 })
  } catch (error) {
    // Accounting never fails a request that already succeeded.
    console.warn(
      JSON.stringify({
        level: 'warn',
        event: 'usage_count_failed',
        requestId: c.get('requestId'),
        message: error instanceof Error ? error.message : String(error),
      }),
    )
  }
}

/** The three record types the workspace-wide cap covers. */
const RECORD_CREATES = new Set(['/api/contacts', '/api/companies', '/api/deals'])

/** Refuses a create once the workspace is at its record cap. */
export const enforceRecordCapacity: MiddlewareHandler<AppContext> = async (c, next) => {
  const path = c.req.path.replace(/\/+$/, '')
  if (c.req.method !== 'POST' || !RECORD_CREATES.has(path)) return next()

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const used = await recordCount(db, workspaceId)
  if (used >= FREE_LIMITS.records) {
    return planLimit(c, {
      metric: 'records',
      limit: FREE_LIMITS.records,
      used,
      message: `This workspace is at its ${FREE_LIMITS.records.toLocaleString('en-US')}-record free-plan limit. Remove unused records or wait until reset.`,
    })
  }
  await next()
}

/** Days of daily counters the product keeps; older rows carry no decision. */
export const USAGE_RETENTION_DAYS = 7
/** Rows deleted per nightly run: one statement, so a big backlog drains over days. */
const PRUNE_BATCH = 5_000

/**
 * Drops counters older than the retention window. The kill switch and the meters
 * only ever read today, so the rest is history nobody asks for; the batch bound
 * keeps the nightly job inside the D1 write budget even after a long backlog.
 */
export async function pruneUsageCounters(env: { DB?: D1Database }, at = Date.now()): Promise<number> {
  if (!env.DB) return 0
  const cutoff = utcDay(at - USAGE_RETENTION_DAYS * DAY_MS)
  const result = await env.DB.prepare(
    `DELETE FROM usage_counters WHERE rowid IN (SELECT rowid FROM usage_counters WHERE period < ? LIMIT ?)`,
  )
    .bind(cutoff, PRUNE_BATCH)
    .run()
  // Monthly R2 counters outlive the daily window by a month, so they are pruned
  // against their own cutoff (the month before last) instead of the day cutoff.
  await env.DB.prepare(`DELETE FROM r2_ops WHERE period < ?`)
    .bind(utcMonth(at - 62 * DAY_MS))
    .run()
  return Number(result.meta.changes ?? 0)
}

/** Bytes → "512 MB", for messages. */
export function formatBytes(bytes: number): string {
  if (bytes >= GB) return `${(bytes / GB).toFixed(bytes % GB === 0 ? 0 : 1)} GB`
  return `${Math.round(bytes / MB)} MB`
}
