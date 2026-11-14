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
  const csp = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "media-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')

  headers.set('Content-Security-Policy', csp)
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('X-Frame-Options', 'DENY')
  headers.set('Referrer-Policy', 'no-referrer')
  headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()')
  headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  // Only meaningful over HTTPS; harmless locally and avoids a mixed-signal header.
  if (new URL(c.req.url).protocol === 'https:') {
    headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains')
  }

  // Asset responses never take pending headers, so the request id is applied to
  // the rebuilt (mutable) response here, where every path passes through.
  const requestId = c.get('requestId')
  if (requestId) headers.set('X-Request-Id', requestId)

  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers })
}

export type RateBucket = 'mutate' | 'search' | 'overview' | 'upload'

/** Requests allowed per window. Chosen so a person cannot hit them by clicking. */
const LIMITS: Record<RateBucket, { limit: number; windowMs: number }> = {
  mutate: { limit: 300, windowMs: 60_000 },
  search: { limit: 120, windowMs: 60_000 },
  overview: { limit: 60, windowMs: 60_000 },
  upload: { limit: 30, windowMs: 60_000 },
}

/**
 * D1-backed fixed-window limiter: one upsert per request, works on Workers
 * without Durable Objects or KV. The counter and its read are the same
 * statement (`RETURNING`), so parallel requests cannot all pass.
 */
export async function consume(c: Context<AppContext>, bucket: RateBucket) {
  const db = c.get('db')
  const owner = c.get('user').sub
  const { limit, windowMs } = LIMITS[bucket]
  const nowMs = Date.now()
  const windowStart = Math.floor(nowMs / windowMs) * windowMs

  const row = await db
    .prepare(
      `INSERT INTO rate_limits (owner_sub, bucket, window_start, count) VALUES (?, ?, ?, 1)
       ON CONFLICT(owner_sub, bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(owner, bucket, windowStart)
    .first<{ count: number }>()

  const count = Number(row?.count ?? 1)
  const resetSeconds = Math.max(1, Math.ceil((windowStart + windowMs - nowMs) / 1000))
  c.header('X-RateLimit-Limit', String(limit))
  c.header('X-RateLimit-Remaining', String(Math.max(0, limit - count)))
  c.header('X-RateLimit-Reset', String(resetSeconds))

  if (count > limit) {
    c.header('Retry-After', String(resetSeconds))
    return fail(c, 'rate_limited', `Too many requests. Try again in ${resetSeconds}s.`, 429, undefined)
  }

  // Best-effort cleanup of expired windows (cheap thanks to rate_limits_window).
  if (count === 1) {
    await db.prepare(`DELETE FROM rate_limits WHERE window_start < ?`).bind(windowStart - windowMs * 5).run()
  }
  return null
}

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
