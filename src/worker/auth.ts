import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { AuthNotConfiguredError, InvalidTokenError, verifyFirebaseToken } from './firebase'
import { fail } from './http'
import { AUTH_FAILURE_LIMIT, consumeIp } from './security'
import { AccessRevokedError, resolveWorkspace } from './tenancy'

/** True when the Origin header matches the request's own origin. */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('Origin')
  return Boolean(origin) && origin === new URL(request.url).origin
}

/**
 * Reads and discards a request body we are about to refuse.
 *
 * A rejected mutation that leaves its body unread can leave the HTTP connection
 * half-consumed; the next keep-alive request on that connection is then reset
 * instead of answered. Reading it out costs nothing we were not already sent.
 */
async function discardBody(c: Context<AppContext>): Promise<void> {
  try {
    await c.req.raw.text()
  } catch {
    /* an unreadable body does not change the refusal */
  }
}

/**
 * Every rejected sign-in is counted against the client address: ten failures a
 * minute, then 429. The counter is IP-keyed (no workspace exists yet), so a
 * guessing loop is throttled before it can touch a tenant's rows — and, because
 * the count lives in isolate memory, a bad token costs no D1 write until the
 * address is actually throttled.
 */
async function refuseSignIn(c: Context<AppContext>, code: 'unauthenticated' | 'auth_not_configured', message: string) {
  const limited = await consumeIp(c, {
    bucket: 'auth_failure',
    limit: AUTH_FAILURE_LIMIT.limit,
    windowMs: AUTH_FAILURE_LIMIT.windowMs,
  })
  if (limited) return limited
  return fail(c, code, message, 401)
}

/**
 * Verifies the Firebase ID token, keeps the `users` row in step with the
 * provider, and resolves the workspace from the membership table.
 *
 * Identity is never inferred: a request without a valid token is 401. The
 * same-origin check stays in front of mutations as a second layer, so a stolen
 * token still needs a same-origin page to be replayed from.
 */
export const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  const { method } = c.req
  const isMutation = method !== 'GET' && method !== 'HEAD'
  if (isMutation && !isSameOriginRequest(c.req.raw)) {
    await discardBody(c)
    return fail(c, 'forbidden', 'Cross-origin request refused.', 403)
  }

  let identity
  try {
    identity = await verifyFirebaseToken(c.req.raw, c.env)
  } catch (error) {
    if (isMutation) await discardBody(c)
    if (error instanceof AuthNotConfiguredError) {
      return refuseSignIn(c, 'auth_not_configured', error.message)
    }
    if (error instanceof InvalidTokenError) {
      return refuseSignIn(c, 'unauthenticated', `Sign in to continue. ${error.message}`)
    }
    throw error
  }
  if (!identity) {
    if (isMutation) await discardBody(c)
    return refuseSignIn(c, 'unauthenticated', 'Sign in to continue.')
  }

  c.set('identity', identity)
  c.set('user', {
    sub: identity.userId,
    name: identity.name ?? '',
    email: identity.email ?? '',
    ...(identity.picture ? { picture: identity.picture } : {}),
  })

  try {
    c.set('workspace', await resolveWorkspace(c.get('db'), identity))
  } catch (error) {
    if (error instanceof AccessRevokedError) return fail(c, 'access_revoked', error.message, 403)
    throw error
  }
  // Suspension is reversible and deletes nothing: the operator's switch refuses
  // every tenant request until it is turned back off.
  if (c.get('workspace').status === 'suspended') {
    if (isMutation) await discardBody(c)
    return fail(
      c,
      'workspace_suspended',
      'This workspace is suspended. Its data is safe; contact the operator to restore access.',
      403,
    )
  }
  await next()
}

export function privateJson<T>(c: Context<AppContext>, body: T, status = 200) {
  c.header('Cache-Control', 'private, no-store')
  return c.json(body as never, status as never)
}
