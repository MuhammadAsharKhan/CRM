import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'

/**
 * Security headers for every response the Worker produces (HTML, JS, CSS, JSON
 * and downloads). The CSP allows the Vite dev client's inline bootstrap only in
 * development; production ships `script-src 'self'`.
 */
export const securityHeaders: MiddlewareHandler<AppContext> = async (c, next) => {
  await next()

  // Asset responses from ASSETS.fetch have immutable headers, so merge into a
  // fresh Headers object and rebuild the response instead of mutating it.
  const headers = new Headers(c.res.headers)
  const dev = Boolean(import.meta.env?.DEV)
  const scriptSrc = dev ? "'self' 'unsafe-inline'" : "'self'"
  // Firebase Authentication is the one third party the browser talks to: the
  // Identity Toolkit hosts sign-in and Google's avatar photos come from
  // googleusercontent. Everything else stays first-party.
  const firebaseConnect = 'https://identitytoolkit.googleapis.com https://securetoken.googleapis.com'
  const emulator = dev ? ' http://127.0.0.1:9099 http://localhost:9099' : ''
  // The SDK runs the popup handshake inside a hidden iframe served from the
  // project's auth domain. Without that origin in `frame-src` the browser blocks
  // the frame, the popup never receives its result, and every Google sign-in
  // ends as `auth/popup-closed-by-user`. Derived from the same project id the
  // Worker verifies tokens against, so the two can never drift apart.
  const firebaseFrame = c.env.FIREBASE_PROJECT_ID ? `https://${c.env.FIREBASE_PROJECT_ID}.firebaseapp.com` : ''
  const embeddable = new URL(c.req.url).pathname.startsWith('/f/')
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc} https://apis.google.com`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "font-src 'self'",
    `connect-src 'self' ${firebaseConnect} https://www.googleapis.com${emulator}`,
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-src https://accounts.google.com https://apis.google.com${firebaseFrame ? ` ${firebaseFrame}` : ''}`,
    // A public lead form is meant to be embedded on a customer's site; every
    // other page refuses framing outright.
    embeddable ? "frame-ancestors *" : "frame-ancestors 'none'",
  ].join('; ')

  headers.set('Content-Security-Policy', csp)
  headers.set('X-Content-Type-Options', 'nosniff')
  if (embeddable) headers.delete('X-Frame-Options')
  else headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  // `same-origin-allow-popups` keeps `window.open` usable for the Google sign-in
  // popup; plain `same-origin` severs the opener and the SDK never sees the result.
  headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  // Only meaningful over HTTPS. Behind Cloudflare the Worker sees the origin as
  // http, so `x-forwarded-proto` is the signal; a plain-http local request gets
  // no HSTS header (browsers ignore it there anyway).
  const secure = new URL(c.req.url).protocol === 'https:' || c.req.header('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'
  if (secure) headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')

  // Asset responses never take pending headers, so the request id is applied to
  // the rebuilt (mutable) response here, where every path passes through.
  const requestId = c.get('requestId')
  if (requestId) headers.set('X-Request-Id', requestId)

  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers })
}

export type RateBucket = 'mutate' | 'search' | 'overview' | 'upload'

/** Requests allowed per window. Chosen so a person cannot hit them by clicking. */
export const LIMITS: Record<RateBucket, { limit: number; windowMs: number }> = {
  mutate: { limit: 300, windowMs: 60_000 },
  search: { limit: 120, windowMs: 60_000 },
  overview: { limit: 60, windowMs: 60_000 },
  upload: { limit: 30, windowMs: 60_000 },
}

/**
 * Isolate-local state behind the limiters.
 *
 * Counters live in memory first, because a limiter that writes on every
 * request is itself an amplification vector: a stranger with a bad token (or a
 * bot posting a public form) could turn each refused request into a D1 write on
 * our bill. D1 is only touched once a window is exhausted.
 *
 * The state hangs off the `DB` binding, which is a stable handle for the life of
 * an isolate. That keeps environments — and test harnesses sharing this module
 * — from ever sharing counters.
 */
interface LocalState {
  /** `<workspace>|<bucket>|ip:<addr>` → the window this isolate is counting. */
  windows: Map<string, { windowStart: number; count: number; flushed: boolean }>
  /** `<workspace>|<user>|<bucket>` → the instant this window's limit frees up. */
  blocked: Map<string, number>
}

const localStates = new WeakMap<object, LocalState>()
/** Above this many live entries, expired ones are swept. */
const LOCAL_CAP = 20_000

function localStateFor(db: object): LocalState {
  let state = localStates.get(db)
  if (!state) {
    state = { windows: new Map(), blocked: new Map() }
    localStates.set(db, state)
  }
  return state
}

function pruneLocal(state: LocalState, nowMs: number) {
  if (state.windows.size > LOCAL_CAP) {
    for (const [key, entry] of state.windows) if (entry.windowStart + 120_000 < nowMs) state.windows.delete(key)
  }
  if (state.blocked.size > LOCAL_CAP) {
    for (const [key, until] of state.blocked) if (until <= nowMs) state.blocked.delete(key)
  }
}

/**
 * D1-backed fixed-window limiter for authenticated requests: one upsert per
 * allowed request, works on Workers without Durable Objects or KV. The counter
 * and its read are the same statement (`RETURNING`), so parallel requests cannot
 * all pass. The window is per user inside the resolved workspace.
 *
 * Once a window is exhausted the refusal is remembered in the isolate, so
 * retrying a 429 does not write to D1 either.
 */
export async function consume(c: Context<AppContext>, bucket: RateBucket) {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const { limit, windowMs } = LIMITS[bucket]
  const nowMs = Date.now()
  const windowStart = Math.floor(nowMs / windowMs) * windowMs
  const resetSeconds = Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000))
  const state = localStateFor(db)
  pruneLocal(state, nowMs)

  const key = `${workspaceId}|${userId}|${bucket}`
  const blockedUntil = state.blocked.get(key) ?? 0
  if (blockedUntil > nowMs) {
    const wait = Math.max(1, Math.ceil((blockedUntil - nowMs) / 1000))
    c.header('X-RateLimit-Limit', String(limit))
    c.header('X-RateLimit-Remaining', '0')
    c.header('X-RateLimit-Reset', String(wait))
    c.header('Retry-After', String(wait))
    return fail(c, 'rate_limited', `Too many requests. Try again in ${wait}s.`, 429, undefined)
  }

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (workspace_id, user_id, bucket, window_start, count) VALUES (?, ?, ?, ?, 1)
       ON CONFLICT(workspace_id, user_id, bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(workspaceId, userId, bucket, windowStart)
    .first<{ count: number }>()

  const count = Number(row?.count ?? 1)
  c.header('X-RateLimit-Limit', String(limit))
  c.header('X-RateLimit-Remaining', String(Math.max(0, limit - count)))
  c.header('X-RateLimit-Reset', String(resetSeconds))

  if (count > limit) {
    state.blocked.set(key, windowStart + windowMs)
    c.header('Retry-After', String(resetSeconds))
    return fail(c, 'rate_limited', `Too many requests. Try again in ${resetSeconds}s.`, 429, undefined)
  }

  // Best-effort cleanup of expired windows (cheap thanks to rate_limits_ws).
  if (count === 1) {
    await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(windowStart - windowMs * 5).run()
  }
  return null
}

/**
 * The client address for unauthenticated routes. Cloudflare sets
 * `cf-connecting-ip`; a forwarded header is the fallback (and is all a local
 * test has). Never treated as an identity, only as a rate-limit key.
 */
export function clientIp(request: Request): string {
  const direct = request.headers.get('cf-connecting-ip')?.trim()
  if (direct) return direct
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || 'unknown'
}

export interface IpLimitOptions {
  /** Counter namespace: `auth_failure` for sign-ins, `form` for lead forms. */
  bucket: string
  /** Owner of the persisted counter; `public` when no workspace exists yet. */
  workspaceId?: string
  limit: number
  windowMs: number
  /** What was attempted too often, used in the 429 message. */
  noun?: string
}

/**
 * Fixed-window limit for a request that has no trustworthy caller yet: failed
 * sign-in attempts and public form submissions. The key is the client address.
 *
 * Counting happens in isolate memory. The first request of a window reads the
 * shared row once (so an address blocked by another isolate — or before a
 * restart — stays blocked) and a row is written once, when the window is first
 * exceeded. A rejected attempt therefore costs no database write: ten 401s write
 * nothing, and the eleventh writes one row and keeps being refused from memory.
 */
export async function consumeIp(c: Context<AppContext>, options: IpLimitOptions): Promise<Response | null> {
  const db = c.get('db')
  if (!db) return null
  const { bucket, limit, windowMs, workspaceId = 'public', noun = 'attempts' } = options
  const ip = clientIp(c.req.raw)
  const nowMs = Date.now()
  const windowStart = Math.floor(nowMs / windowMs) * windowMs
  const retryAfter = Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000))
  const state = localStateFor(db)
  pruneLocal(state, nowMs)

  const key = `${workspaceId}|${bucket}|ip:${ip}`
  let entry = state.windows.get(key)
  if (entry && entry.windowStart !== windowStart) entry = undefined

  if (!entry) {
    // One shared read per address per window. Another isolate may already have
    // blocked it, and the persisted count carries on after a restart instead of
    // resetting to zero. A read is cheap; the write it replaces was not.
    const row = await db
      .prepare(
        `SELECT count FROM rate_limits WHERE workspace_id = ? AND user_id = ? AND bucket = ? AND window_start = ?`,
      )
      .bind(workspaceId, `ip:${ip}`, bucket, windowStart)
      .first<{ count: number }>()
    entry = { windowStart, count: Number(row?.count ?? 0), flushed: false }
  }

  entry.count += 1
  state.windows.set(key, entry)

  c.header('X-RateLimit-Limit', String(limit))
  c.header('X-RateLimit-Remaining', String(Math.max(0, limit - entry.count)))
  if (entry.count <= limit) return null

  // Persist once per window, not once per attempt. `MAX` keeps a concurrent
  // isolate's higher count instead of lowering it.
  if (!entry.flushed) {
    entry.flushed = true
    await db
      .prepare(
        `INSERT INTO rate_limits (workspace_id, user_id, bucket, window_start, count) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(workspace_id, user_id, bucket, window_start) DO UPDATE SET count = MAX(count, excluded.count)`,
      )
      .bind(workspaceId, `ip:${ip}`, bucket, windowStart, entry.count)
      .run()
    // Expired windows are otherwise never retried, so they would linger forever.
    // Indexed by (workspace_id, bucket, window_start) and run once per blocked
    // window per address.
    await db
      .prepare(`DELETE FROM rate_limits WHERE workspace_id = ? AND bucket = ? AND window_start < ?`)
      .bind(workspaceId, bucket, windowStart - windowMs * 5)
      .run()
  }

  c.header('Retry-After', String(retryAfter))
  return fail(c, 'rate_limited', `Too many ${noun}. Try again in ${retryAfter}s.`, 429)
}

/** 10 failed authentications a minute per IP, then 429 until the window turns. */
export const AUTH_FAILURE_LIMIT = { limit: 10, windowMs: 60_000 }

/** Picks the bucket for a request and refuses with 429 when it is exhausted. */
export const rateLimit: MiddlewareHandler<AppContext> = async (c, next) => {
  const { method } = c.req
  const path = c.req.path
  let bucket: RateBucket | null = null
  if (method === 'GET' || method === 'HEAD') {
    if (path === '/api/search' || path.startsWith('/api/search/')) bucket = 'search'
    else if (path === '/api/overview') bucket = 'overview'
  } else if (path.startsWith('/api/files')) {
    bucket = 'upload'
  } else {
    bucket = 'mutate'
  }

  if (bucket) {
    const limited = await consume(c, bucket)
    if (limited) return limited
  }
  await next()
}
