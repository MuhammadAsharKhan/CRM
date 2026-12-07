// /api/platform/* — the control plane.
//
// Everything here is aggregate. A workspace detail carries counts, storage,
// usage and status; it never carries a contact, a company, a deal, a task, an
// activity, a file or a note, even when the operator guesses an id. The lint in
// scripts/check-control-plane.mjs enforces that mechanically: a forbidden table
// name may only appear inside a COUNT(*) aggregate.
//
// Every mutation writes an audit_events row with workspace_id NULL, which is how
// `GET /audit` finds platform actions and how tenant audit views exclude them.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import { mapAuditEvent } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { healthSnapshot } from '../observability'
import { auditPlatform, drainBody, killSwitchState, setKillSwitch, superadminCount } from '../platform'
import {
  FREE_LIMITS,
  NEURONS_PER_AI_CALL,
  PLATFORM_BUDGET,
  R2_BUDGET,
  platformStatus,
  r2OpsThisMonth,
  r2StoredBytes,
  storageBytes,
  utcDay,
} from '../limits'
import { resetDemoWorkspace } from './demo'
import { readPaging } from '../../shared/pagination'
import { parseKillSwitch, parsePlatformReason } from '../../shared/schemas'

export const platform = new Hono<AppContext>()

/** One day's counters for one or more workspaces, summed by SQL. */
async function usageToday(db: D1Database, workspaceId?: string): Promise<Record<string, number>> {
  const rows = workspaceId
    ? await db
        .prepare(`SELECT metric, COALESCE(SUM(count), 0) AS n FROM usage_counters WHERE period = ? AND workspace_id = ? GROUP BY metric`)
        .bind(utcDay(), workspaceId)
        .all<{ metric: string; n: number }>()
    : await db
        .prepare(`SELECT metric, COALESCE(SUM(count), 0) AS n FROM usage_counters WHERE period = ? GROUP BY metric`)
        .bind(utcDay())
        .all<{ metric: string; n: number }>()
  return Object.fromEntries(rows.results.map((row) => [row.metric, Number(row.n)]))
}

/**
 * The four record counts for a set of workspaces, one aggregate statement per
 * table. This is the only place a tenant table is named in this router, and the
 * statement selects nothing but `COUNT(*)` grouped by workspace.
 */
async function recordCounts(db: D1Database, ids: string[]): Promise<Map<string, { contacts: number; companies: number; deals: number; tasks: number }>> {
  const out = new Map<string, { contacts: number; companies: number; deals: number; tasks: number }>()
  for (const id of ids) out.set(id, { contacts: 0, companies: 0, deals: 0, tasks: 0 })
  if (!ids.length) return out
  const marks = ids.map(() => '?').join(', ')
  const [contacts, companies, deals, tasks] = await db.batch([
    db.prepare(`SELECT workspace_id, COUNT(*) AS n FROM contacts WHERE workspace_id IN (${marks}) AND deleted_at IS NULL GROUP BY workspace_id`).bind(...ids),
    db.prepare(`SELECT workspace_id, COUNT(*) AS n FROM companies WHERE workspace_id IN (${marks}) AND deleted_at IS NULL GROUP BY workspace_id`).bind(...ids),
    db.prepare(`SELECT workspace_id, COUNT(*) AS n FROM deals WHERE workspace_id IN (${marks}) AND deleted_at IS NULL GROUP BY workspace_id`).bind(...ids),
    db.prepare(`SELECT workspace_id, COUNT(*) AS n FROM tasks WHERE workspace_id IN (${marks}) AND deleted_at IS NULL GROUP BY workspace_id`).bind(...ids),
  ])
  const assign = (result: D1Result<unknown>, key: 'contacts' | 'companies' | 'deals' | 'tasks') => {
    for (const row of result.results as { workspace_id: string; n: number }[]) {
      const entry = out.get(row.workspace_id)
      if (entry) entry[key] = Number(row.n)
    }
  }
  assign(contacts, 'contacts')
  assign(companies, 'companies')
  assign(deals, 'deals')
  assign(tasks, 'tasks')
  return out
}

async function memberCounts(db: D1Database, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (!ids.length) return out
  const marks = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT workspace_id, COUNT(*) AS n FROM memberships WHERE status = 'active' AND workspace_id IN (${marks}) GROUP BY workspace_id`)
    .bind(...ids)
    .all<{ workspace_id: string; n: number }>()
  for (const row of rows.results) out.set(row.workspace_id, Number(row.n))
  return out
}

async function ownerEmails(db: D1Database, ids: string[]): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>()
  if (!ids.length) return out
  const marks = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT m.workspace_id, u.email FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.role = 'owner' AND m.workspace_id IN (${marks})`)
    .bind(...ids)
    .all<{ workspace_id: string; email: string | null }>()
  for (const row of rows.results) out.set(row.workspace_id, row.email ?? null)
  return out
}

/** Last sign of life per workspace. Control-plane rows are excluded by the join. */
async function lastActivity(db: D1Database, ids: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>()
  if (!ids.length) return out
  const marks = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT workspace_id, MAX(created_at) AS at FROM audit_events WHERE workspace_id IN (${marks}) GROUP BY workspace_id`)
    .bind(...ids)
    .all<{ workspace_id: string; at: number }>()
  for (const row of rows.results) out.set(row.workspace_id, Number(row.at))
  return out
}

async function workspaceStorage(db: D1Database, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const id of ids) out.set(id, await storageBytes(db, id))
  return out
}

interface WorkspaceRow {
  id: string
  name: string
  status: string
  created_at: number
  demo_mode: number
}

/** The one workspace row shape the control plane will ever expose. */
async function shapeWorkspaces(db: D1Database, rows: WorkspaceRow[]) {
  const ids = rows.map((row) => row.id)
  const [members, owners, last, storage, records] = await Promise.all([
    memberCounts(db, ids),
    ownerEmails(db, ids),
    lastActivity(db, ids),
    workspaceStorage(db, ids),
    recordCounts(db, ids),
  ])
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    ownerEmail: owners.get(row.id) ?? null,
    memberCount: members.get(row.id) ?? 0,
    recordCounts: records.get(row.id) ?? { contacts: 0, companies: 0, deals: 0, tasks: 0 },
    storageBytes: storage.get(row.id) ?? 0,
    status: row.status,
    createdAt: Number(row.created_at),
    lastActivityAt: last.get(row.id) ?? null,
  }))
}

platform.get('/overview', async (c) => {
  const db = c.get('db')
  const [workspaces, users, members, storage, usage, platform, r2Bytes, r2Writes, r2Reads] = await Promise.all([
    db.prepare(`SELECT COUNT(*) AS n FROM workspaces`).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM users`).first<{ n: number }>(),
    db.prepare(`SELECT COUNT(*) AS n FROM memberships WHERE status = 'active'`).first<{ n: number }>(),
    r2StoredBytes(db),
    usageToday(db),
    platformStatus(db),
    r2StoredBytes(db),
    r2OpsThisMonth(db, 'r2_writes'),
    r2OpsThisMonth(db, 'r2_reads'),
  ])
  return privateJson(c, {
    totals: {
      workspaces: Number(workspaces?.n ?? 0),
      users: Number(users?.n ?? 0),
      membersActive: Number(members?.n ?? 0),
      storageBytes: Number(storage),
      aiCallsToday: usage.ai_calls ?? 0,
      requestsToday: usage.requests ?? 0,
      writesToday: usage.writes ?? 0,
    },
    limits: {
      records: FREE_LIMITS.records,
      members: FREE_LIMITS.members,
      storageBytes: FREE_LIMITS.storageBytes,
      aiCallsPerDay: FREE_LIMITS.aiCallsPerDay,
      emailsPerDay: FREE_LIMITS.emailsPerDay,
      importRows: FREE_LIMITS.importRows,
      webhooks: FREE_LIMITS.webhooks,
      platform: PLATFORM_BUDGET,
      neuronsPerAiCall: NEURONS_PER_AI_CALL,
      r2: { ...R2_BUDGET, writesThisMonth: Number(r2Writes), readsThisMonth: Number(r2Reads), storedBytes: Number(r2Bytes) },
    },
    degraded: platform.degraded,
    resetsAt: new Date(platform.resetAt).toISOString(),
  })
})

platform.get('/workspaces', async (c) => {
  const db = c.get('db')
  const params = new URL(c.req.url).searchParams
  const paging = readPaging(params)
  const q = (params.get('q') ?? '').trim()
  const like = `%${q.replace(/[%_]/g, '')}%`

  const where = q ? `WHERE lower(name) LIKE lower(?)` : ''
  const binds: unknown[] = q ? [like] : []
  const [rows, total] = await db.batch([
    db
      .prepare(`SELECT id, name, status, created_at, demo_mode FROM workspaces ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM workspaces ${where}`).bind(...binds),
  ])
  const items = await shapeWorkspaces(db, rows.results as unknown as WorkspaceRow[])
  const count = Number((total.results[0] as { n: number }).n)
  return privateJson(c, {
    items,
    total: count,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + items.length < count,
  })
})

platform.get('/workspaces/:id', async (c) => {
  const db = c.get('db')
  const row = await db
    .prepare(`SELECT id, name, status, created_at, demo_mode FROM workspaces WHERE id = ?`)
    .bind(c.req.param('id'))
    .first<WorkspaceRow>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)

  const [shaped] = await shapeWorkspaces(db, [row])
  const usage = await usageToday(db, row.id)
  return privateJson(c, {
    ...shaped,
    aiCallsToday: usage.ai_calls ?? 0,
    requestsToday: usage.requests ?? 0,
    writesToday: usage.writes ?? 0,
    emailsSentToday: usage.emails ?? 0,
  })
})

platform.post('/workspaces/:id/suspend', async (c) => {
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parsePlatformReason(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'A reason is required.', 400, parsed.fields)

  const db = c.get('db')
  const target = c.req.param('id')
  const row = await db.prepare(`SELECT id, status FROM workspaces WHERE id = ?`).bind(target).first<{ id: string; status: string }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)

  // Idempotent: suspending a suspended workspace is a no-op, and is not logged
  // twice, so the audit trail reads as the actions that actually changed state.
  if (row.status !== 'suspended') {
    await db.prepare(`UPDATE workspaces SET status = 'suspended' WHERE id = ?`).bind(target).run()
    await auditPlatform(c, {
      action: 'platform.workspace.suspend',
      targetType: 'workspace',
      targetId: target,
      metadata: { reason: parsed.value.reason, previousStatus: row.status },
    })
  }
  return privateJson(c, { id: target, status: 'suspended' })
})

platform.post('/workspaces/:id/unsuspend', async (c) => {
  await drainBody(c)
  const db = c.get('db')
  const target = c.req.param('id')
  const row = await db.prepare(`SELECT id, status FROM workspaces WHERE id = ?`).bind(target).first<{ id: string; status: string }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)

  if (row.status !== 'active') {
    await db.prepare(`UPDATE workspaces SET status = 'active' WHERE id = ?`).bind(target).run()
    await auditPlatform(c, {
      action: 'platform.workspace.unsuspend',
      targetType: 'workspace',
      targetId: target,
      metadata: { previousStatus: row.status },
    })
  }
  return privateJson(c, { id: target, status: 'active' })
})

platform.post('/demo/reset', async (c) => {
  // Idempotent and body-less by design, but the request body still has to be read.
  await drainBody(c)
  const reset = await resetDemoWorkspace(c.env)
  await auditPlatform(c, { action: 'platform.demo.reset', targetType: 'workspace', targetId: 'ws-demo', metadata: { reset } })
  return privateJson(c, { ok: true, reset })
})

platform.get('/usage', async (c) => {
  const db = c.get('db')
  const [usage, platform, r2Writes, r2Reads, r2Bytes, killSwitch] = await Promise.all([
    usageToday(db),
    platformStatus(db),
    r2OpsThisMonth(db, 'r2_writes'),
    r2OpsThisMonth(db, 'r2_reads'),
    r2StoredBytes(db),
    killSwitchState(db),
  ])
  const today = utcDay()
  const neuronSpend = (usage.ai_calls ?? 0) * NEURONS_PER_AI_CALL
  const metric = (label: string, used: number, limit: number, unit: 'count' | 'bytes' = 'count') => ({
    label,
    used,
    limit,
    unit,
    percent: limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0,
  })

  return privateJson(c, {
    day: today,
    resetsAt: new Date(platform.resetAt).toISOString(),
    degraded: platform.degraded,
    metrics: [
      metric('Requests', usage.requests ?? 0, PLATFORM_BUDGET.requestsPerDay),
      metric('Writes', usage.writes ?? 0, PLATFORM_BUDGET.writesPerDay),
      metric('AI neurons (estimated)', neuronSpend, PLATFORM_BUDGET.neuronsPerDay),
      metric('AI drafts', usage.ai_calls ?? 0, FREE_LIMITS.aiCallsPerDay),
      metric('Emails', usage.emails ?? 0, FREE_LIMITS.emailsPerDay),
      metric('R2 uploads this month', Number(r2Writes), R2_BUDGET.classAPerMonth),
      metric('R2 downloads this month', Number(r2Reads), R2_BUDGET.classBPerMonth),
      metric('R2 storage', Number(r2Bytes), R2_BUDGET.storageBytes, 'bytes'),
    ],
    history: await usageHistory(db),
    killSwitch,
  })
})

/** Seven UTC days of deployment-wide counters, for the Usage sparklines. */
async function usageHistory(db: D1Database): Promise<{ period: string; requests: number; writes: number; aiCalls: number }[]> {
  const rows = await db
    .prepare(
      `SELECT period, metric, COALESCE(SUM(count), 0) AS n FROM usage_counters
       WHERE period >= ? GROUP BY period, metric ORDER BY period`,
    )
    .bind(utcDay(Date.now() - 6 * 86_400_000))
    .all<{ period: string; metric: string; n: number }>()
  const byDay = new Map<string, { requests: number; writes: number; aiCalls: number }>()
  for (let i = 6; i >= 0; i -= 1) {
    byDay.set(utcDay(Date.now() - i * 86_400_000), { requests: 0, writes: 0, aiCalls: 0 })
  }
  for (const row of rows.results) {
    const day = byDay.get(row.period)
    if (!day) continue
    if (row.metric === 'requests') day.requests = Number(row.n)
    if (row.metric === 'writes') day.writes = Number(row.n)
    if (row.metric === 'ai_calls') day.aiCalls = Number(row.n)
  }
  return [...byDay.entries()].map(([period, value]) => ({ period, ...value }))
}

platform.post('/kill-switch', async (c) => {
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseKillSwitch(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the switch settings.', 400, parsed.fields)

  const state = await setKillSwitch(c.get('db'), { ...parsed.value, userId: c.get('identity').userId })
  await auditPlatform(c, {
    action: parsed.value.enabled ? 'platform.kill_switch.enable' : 'platform.kill_switch.disable',
    targetType: 'deployment',
    targetId: null,
    metadata: { reason: parsed.value.reason },
  })
  return privateJson(c, state)
})

platform.get('/audit', async (c) => {
  const db = c.get('db')
  const params = new URL(c.req.url).searchParams
  const paging = readPaging(params, 50)
  const action = (params.get('action') ?? '').trim()
  // `workspace_id IS NULL` is what marks a control-plane row, and it is the only
  // test that keeps an operator's history visible after their role is revoked.
  const where = [`a.actor_id IS NOT NULL`]
  const binds: unknown[] = []
  if (action) {
    where.push(`a.action LIKE ?`)
    binds.push(`${action}%`)
  }
  const clause = where.join(' AND ')
  const [rows, total] = await db.batch([
    db
      .prepare(
        `SELECT a.*, COALESCE(NULLIF(u.name, ''), u.email) AS actor_name FROM audit_events a LEFT JOIN users u ON u.id = a.actor_id
         WHERE a.workspace_id IS NULL AND ${clause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM audit_events a WHERE a.workspace_id IS NULL AND ${clause}`).bind(...binds),
  ])
  const count = Number((total.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapAuditEvent),
    total: count,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < count,
  })
})

platform.get('/health', async (c) => {
  const snapshot = await healthSnapshot(c)
  const killSwitch = await killSwitchState(c.get('db'))
  return privateJson(c, {
    ...snapshot,
    bindings: {
      database: c.env.DB ? 'ok' : 'missing',
      storage: c.env.FILES ? 'ok' : 'missing',
      assets: c.env.ASSETS ? 'ok' : 'missing',
      jwksCache: c.env.PUBLIC_JWK_CACHE_KV ? 'ok' : 'missing',
      ai: c.env.AI ? 'ok' : 'missing',
    },
    killSwitch,
    superadminEmails: superadminCount(c.env),
  })
})
