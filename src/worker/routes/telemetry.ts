import { Hono } from 'hono'

import { redact } from '../../shared/observability'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { instanceId, log } from '../observability'

/**
 * Client-side error intake. The browser reports crashes and rejected promises
 * here; the Worker redacts and logs them, and any `ERROR_REPORT_WEBHOOK` sink
 * sees the same structured line. Nothing is stored in D1.
 */
export const telemetry = new Hono<AppContext>()

telemetry.post('/', async (c) => {
  const parsed = await readJson(c)
  if (!parsed.ok) return fail(c, 'validation_error', 'Body must be JSON.', 400)

  const body = (parsed.body ?? {}) as Record<string, unknown>
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (message.length < 3 || message.length > 2000) {
    return fail(c, 'validation_error', 'A message between 3 and 2000 characters is required.', 400, {
      message: 'Required.',
    })
  }

  log('warn', 'client_error', {
    requestId: c.get('requestId'),
    instanceId: instanceId(c.env, c.req.url),
    userId: c.get('user').sub,
    source: 'client',
    clientRequestId: typeof body.requestId === 'string' ? body.requestId.slice(0, 64) : undefined,
    route: typeof body.route === 'string' ? redact(body.route, 200) : undefined,
    message: redact(message),
    stack: typeof body.stack === 'string' ? redact(body.stack, 4000) : undefined,
  })

  return c.body(null, 204)
})
