import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'
import { identityProviderFor, LOOPBACK_IDENTITY } from './identity'
import type { WorkspaceUser } from '../shared/types'

/** Kept for the UI: the identity in the shape `Me.user` already returns. */
export const LOCAL_USER: WorkspaceUser = {
  sub: LOOPBACK_IDENTITY.userId,
  name: LOOPBACK_IDENTITY.name ?? '',
  email: LOOPBACK_IDENTITY.email ?? '',
}

/** True when the Origin header matches the request's own origin. */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('Origin')
  return Boolean(origin) && origin === new URL(request.url).origin
}

/**
 * Attaches the signed-in person and, for mutations, requires a same-origin
 * request. Identity comes only from the provider: a request that carries none
 * is 401, never a fallback, and nothing here reads a user id from the client.
 */
export const requireUser: MiddlewareHandler<AppContext> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  const { method } = c.req
  if (method !== 'GET' && method !== 'HEAD' && !isSameOriginRequest(c.req.raw)) {
    return fail(c, 'forbidden', 'Cross-origin request refused.', 403)
  }
  const identity = await identityProviderFor(c.env).resolve(c.req.raw, c.env)
  if (!identity) return fail(c, 'unauthenticated', 'Sign in to continue.', 401)
  c.set('identity', identity)
  c.set('user', {
    sub: identity.userId,
    name: identity.name ?? '',
    email: identity.email ?? '',
    ...(identity.picture ? { picture: identity.picture } : {}),
  })
  await next()
}

export function privateJson<T>(c: Context<AppContext>, body: T, status = 200) {
  c.header('Cache-Control', 'private, no-store')
  return c.json(body as never, status as never)
}
