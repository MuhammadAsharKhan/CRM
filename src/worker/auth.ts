import type { Context, MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'
import type { WorkspaceUser } from '../shared/types'

// The app has no account system: every request is handled as this one workspace
// owner, and every row is scoped to its `sub`.
export const LOCAL_USER: WorkspaceUser = {
  sub: 'local-user',
  name: 'Alex Morgan',
  email: 'alex@yourcompany.com',
}

/** True when the Origin header matches the request's own origin. */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get('Origin')
  return Boolean(origin) && origin === new URL(request.url).origin
}

/** Attaches the workspace owner and, for mutations, requires a same-origin request. */
export const requireUser: MiddlewareHandler<AppContext> = async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  const { method } = c.req
  if (method !== 'GET' && method !== 'HEAD' && !isSameOriginRequest(c.req.raw)) {
    return fail(c, 'forbidden', 'Cross-origin request refused.', 403)
  }
  c.set('user', LOCAL_USER)
  await next()
}

export function privateJson<T>(c: Context<AppContext>, body: T, status = 200) {
  c.header('Cache-Control', 'private, no-store')
  return c.json(body as never, status as never)
}
