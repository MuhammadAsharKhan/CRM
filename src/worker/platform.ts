// The platform control plane.
//
// A platform admin is an operator of the deployment, not a member of anybody's
// workspace: the role unlocks /api/platform/* and nothing else. It is never
// granted by an API — the only writer is `bootstrapPlatformAdmins`, which reads
// SUPERADMIN_EMAILS and matches it against existing `users` rows.
//
// A non-admin must not learn that the endpoint exists, so every refusal here is
// 404 `not_found` — never 401/403. That is also why the guard verifies the token
// itself instead of reusing requireAuth: requireAuth answers 401 and resolves a
// workspace, and neither is what this surface wants.

import type { Context, MiddlewareHandler } from 'hono'

import { now } from './db'
import type { AppContext, Env } from './env'
import { AuthNotConfiguredError, InvalidTokenError, verifyFirebaseToken } from './firebase'
import { fail } from './http'
import { isSameOriginRequest } from './auth'
import { clientIp, consumeIp } from './security'

/** The operator-facing limit: well above human use, far below a scrape. */
export const PLATFORM_RATE = { bucket: 'platform', limit: 60, windowMs: 60_000 } as const

function superadminEmails(env: Env): string[] {
  return (env.SUPERADMIN_EMAILS ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Grants the operator role to the `users` rows named by SUPERADMIN_EMAILS.
 *
 * Idempotent: `INSERT OR IGNORE` on the user id, so a restart (or a second
 * isolate) adds nothing. A user who does not exist yet is skipped — the next
 * platform request after they sign up picks them up. Revoking is deliberate and
 * manual (see docs/PLATFORM.md); a revoked row is not re-granted here.
 */
export async function bootstrapPlatformAdmins(db: D1Database, env: Env, at = Date.now()): Promise<number> {
  const emails = superadminEmails(env)
  if (!emails.length) return 0
  let added = 0
  for (const email of emails) {
    const user = await db.prepare(`SELECT id FROM users WHERE lower(email) = ? LIMIT 1`).bind(email).first<{ id: string }>()
    if (!user) continue
    const result = await db
      .prepare(
        `INSERT OR IGNORE INTO platform_admins (user_id, email, created_at, created_by)
         VALUES (?, ?, ?, 'bootstrap')`,
      )
      .bind(user.id, email, at)
      .run()
    added += Number(result.meta.changes ?? 0)
  }
  return added
}

/** True only for an active (not revoked) platform admin. */
export async function isPlatformAdmin(db: D1Database, userId: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM platform_admins WHERE user_id = ? AND revoked_at IS NULL`)
    .bind(userId)
    .first<{ ok: number }>()
  return Boolean(row?.ok)
}

/** How many emails the environment names, without exposing their values. */
export function superadminCount(env: Env): number {
  return superadminEmails(env).length
}

// --- IP allowlist -------------------------------------------------------------

function ipv4ToNumber(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    const octet = Number(part)
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return null
    value = value * 256 + octet
  }
  return value
}

/**
 * True when `ip` falls inside any entry of a CSV allowlist.
 *
 * IPv4 supports both a bare address and CIDR (`203.0.113.0/24`); IPv6 entries
 * are compared as exact strings, which covers a single operator address. An
 * unparseable entry is ignored rather than failing the whole list open or shut.
 */
/**
 * Reads and throws away a body the route does not need. A mutation whose body is
 * never read leaves the connection unusable for the next request on it.
 */
export async function drainBody(c: Context<AppContext>): Promise<void> {
  try {
    await c.req.text()
  } catch {
    /* a body that cannot be read is still drained */
  }
}

export function ipAllowed(ip: string, allowlist: string): boolean {
  const entries = allowlist
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
  if (!entries.length) return true
  const candidate = ip.trim()
  const asNumber = ipv4ToNumber(candidate)
  for (const entry of entries) {
    const [network, bits] = entry.split('/')
    if (!bits) {
      if (entry === candidate) return true
      continue
    }
    const base = ipv4ToNumber(network)
    const prefix = Number(bits)
    if (base === null || asNumber === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue
    if (prefix === 0) return true
    const mask = prefix === 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0
    if ((base & mask) === (asNumber & mask)) return true
  }
  return false
}

// --- Middleware ---------------------------------------------------------------

function notFound(c: Context<AppContext>) {
  return fail(c, 'not_found', 'Not found.', 404)
}

/**
 * Gate for /api/platform/*. Order matters: IP allowlist, same-origin guard for
 * mutations, token verification, verified email, then the admin row. Anything
 * that fails is a 404.
 */
export const requirePlatformAdmin: MiddlewareHandler<AppContext> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  const limit = await consumeIp(c, PLATFORM_RATE)
  if (limit) return limit

  const allowlist = c.env.PLATFORM_IP_ALLOWLIST ?? ''
  if (allowlist.trim() && !ipAllowed(clientIp(c.req.raw), allowlist)) return notFound(c)

  const method = c.req.method
  if (method !== 'GET' && method !== 'HEAD' && !isSameOriginRequest(c.req.raw)) {
    return fail(c, 'forbidden', 'Cross-origin request refused.', 403)
  }

  let identity
  try {
    identity = await verifyFirebaseToken(c.req.raw, c.env)
  } catch (error) {
    if (error instanceof InvalidTokenError || error instanceof AuthNotConfiguredError) return notFound(c)
    throw error
  }
  if (!identity) return notFound(c)
  // An unverified address is not an operator identity, and a token minted before
  // the second factor proves nothing about the second factor.
  if (!identity.emailVerified) return notFound(c)
  if (c.env.FIREBASE_REQUIRE_MFA === 'true' && !identity.mfaVerified) return notFound(c)

  const db = c.get('db')
  // Bootstrap on demand rather than on a timer: a person who signs up after the
  // first platform request still becomes an operator, and the INSERT OR IGNORE
  // makes the second check free.
  if (!(await isPlatformAdmin(db, identity.userId))) {
    await bootstrapPlatformAdmins(db, c.env)
    if (!(await isPlatformAdmin(db, identity.userId))) {
      // The body of a refused mutation must be drained: an unread body leaves the
      // connection unusable, and the next request on it fails at the transport.
      if (c.req.method !== 'GET' && c.req.method !== 'HEAD') await drainBody(c)
      return notFound(c)
    }
  }

  c.set('identity', identity)
  c.set('user', {
    sub: identity.userId,
    name: identity.name ?? '',
    email: identity.email ?? '',
    ...(identity.picture ? { picture: identity.picture } : {}),
  })
  await next()
}

// --- Control-plane audit ------------------------------------------------------

export interface PlatformAudit {
  action: string
  targetType: string
  targetId: string | null
  metadata: Record<string, unknown>
}

/**
 * Writes one platform-level audit row: `workspace_id` NULL marks it as a control
 * plane action, which is exactly what `GET /api/platform/audit` reads back.
 */
export async function auditPlatform(c: Context<AppContext>, entry: PlatformAudit): Promise<void> {
  const userId = c.get('identity').userId
  await c
    .get('db')
    .prepare(
      `INSERT INTO audit_events (id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at)
       VALUES (?, NULL, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(crypto.randomUUID(), userId, entry.action, entry.targetType, entry.targetId, JSON.stringify(entry.metadata), now())
    .run()
}

// --- Kill switch --------------------------------------------------------------

export interface KillSwitchState {
  enabled: boolean
  reason: string | null
  since: number | null
  updatedBy: string | null
}

const EXPLICIT_OFF: KillSwitchState = { enabled: false, reason: null, since: null, updatedBy: null }

/** Midnight UTC of the day `at` falls in. */
function startOfUtcDay(at = Date.now()): number {
  const date = new Date(at)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())
}

/**
 * The current switch. A missing row means "off".
 *
 * A switch thrown during a day expires when that day's counters reset: the
 * operator-facing copy promises "everything resumes at 00:00 UTC", and the
 * `Retry-After` on a refused request points at the same instant. The row is
 * kept so the audit trail still shows the operator's action.
 */
export async function killSwitchState(db: D1Database, at = Date.now()): Promise<KillSwitchState> {
  const row = await db
    .prepare(`SELECT value, updated_at, updated_by FROM platform_settings WHERE key = 'kill_switch'`)
    .first<{ value: string; updated_at: number; updated_by: string | null }>()
  if (!row) return EXPLICIT_OFF
  try {
    const parsed = JSON.parse(row.value) as { enabled?: unknown; reason?: unknown }
    if (parsed.enabled === true && Number(row.updated_at) < startOfUtcDay(at)) return EXPLICIT_OFF
    return {
      enabled: parsed.enabled === true,
      reason: typeof parsed.reason === 'string' ? parsed.reason : null,
      since: Number(row.updated_at),
      updatedBy: row.updated_by ?? null,
    }
  } catch {
    // An unreadable row must not silently pause the deployment.
    return EXPLICIT_OFF
  }
}

export async function setKillSwitch(db: D1Database, input: { enabled: boolean; reason: string; userId: string }): Promise<KillSwitchState> {
  const at = now()
  await db
    .prepare(
      `INSERT INTO platform_settings (key, value, updated_at, updated_by) VALUES ('kill_switch', ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
    )
    .bind(JSON.stringify({ enabled: input.enabled, reason: input.reason }), at, input.userId)
    .run()
  return { enabled: input.enabled, reason: input.reason, since: at, updatedBy: input.userId }
}

/** Paths the switch pauses: everything that spends Workers AI, imports or email. */
const EXPENSIVE = [/^\/api\/ai(\/|$)/, /^\/api\/import(\/|$)/, /^\/api\/sequences\/[^/]+\/enroll$/]

export function isExpensivePath(path: string): boolean {
  return EXPENSIVE.some((pattern) => pattern.test(path))
}

/**
 * Answers 503 `service_busy` for expensive work while an operator has the switch
 * on. Cheap reads and ordinary writes never reach this check.
 */
export const enforceKillSwitch: MiddlewareHandler<AppContext> = async (c, next) => {
  if (!isExpensivePath(c.req.path)) return next()
  const db = c.get('db')
  const state = await killSwitchState(db)
  if (!state.enabled) return next()
  // Drain the body: a refused mutation that leaves it unread breaks the connection.
  await drainBody(c)
  const resetAt = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1)
  c.header('Cache-Control', 'private, no-store')
  c.header('Retry-After', String(Math.max(1, Math.ceil((resetAt - Date.now()) / 1000))))
  return c.json(
    {
      error: 'service_busy' as const,
      message: 'Expensive work is paused by the platform operator. It resumes after 00:00 UTC.',
      resetsAt: resetAt,
    },
    503,
  )
}
