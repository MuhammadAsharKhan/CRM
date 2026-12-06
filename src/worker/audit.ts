// One audit row per successful mutation, written by middleware rather than by
// each route: a new endpoint cannot forget to log, and the log can never disagree
// with what the API actually did. The same pass queues webhook deliveries for the
// record events, keeping both hooks in one place.

import type { MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { id, now } from './db'
import { enqueueWebhooks, isWebhookEvent } from './webhooks'

/** Path segment → the record type it acts on. Unknown segments are not logged. */
const TYPE_BY_SEGMENT: Record<string, string> = {
  contacts: 'contact',
  companies: 'company',
  deals: 'deal',
  tasks: 'task',
  activities: 'activity',
  files: 'file',
  members: 'member',
  invitations: 'invitation',
  'custom-fields': 'custom_field',
  pipelines: 'pipeline',
  'lead-forms': 'lead_form',
  'email-templates': 'email_template',
  sequences: 'sequence',
  goals: 'goal',
  webhooks: 'webhook',
  'share-links': 'share_link',
  workspace: 'workspace',
}

const VERB: Record<string, string> = { POST: 'create', PATCH: 'update', PUT: 'update', DELETE: 'delete' }
const PAST: Record<string, string> = { create: 'created', update: 'updated', delete: 'deleted' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_ID = /^[a-z0-9]{20,}$/i

function looksLikeId(value: string | undefined): boolean {
  return Boolean(value && (UUID.test(value) || OPAQUE_ID.test(value)))
}

/** The created/updated record's id, whichever key the route wrapped it in. */
function idFromBody(body: Record<string, unknown> | null): string | null {
  if (!body) return null
  if (typeof body.id === 'string') return body.id
  for (const value of Object.values(body)) {
    if (value && typeof value === 'object' && typeof (value as { id?: unknown }).id === 'string') return (value as { id: string }).id
  }
  return null
}

async function responseData(response: Response): Promise<Record<string, unknown> | null> {
  if (!response.headers.get('content-type')?.includes('application/json')) return null
  try {
    const parsed: unknown = await response.clone().json()
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

export const recordMutations: MiddlewareHandler<AppContext> = async (c, next) => {
  await next()

  const method = c.req.method
  if (method === 'GET' || method === 'HEAD' || c.res.status >= 400) return

  let workspace
  try {
    workspace = c.get('workspace')
  } catch {
    return
  }
  // The demo refuses every mutation, so there is nothing to attribute.
  if (!workspace || workspace.demoMode) return

  const segments = c.req.path.replace(/^\/api\/?/, '').split('/').filter(Boolean)
  const targetType = TYPE_BY_SEGMENT[segments[0] ?? '']
  if (!targetType) return

  const body = await responseData(c.res)
  const fromPath = segments.slice(1).find(looksLikeId)

  const action = method === 'POST' ? (segments.length === 1 || looksLikeId(segments[segments.length - 1]) ? 'create' : segments[segments.length - 1]) : VERB[method]
  if (!action) return

  const targetId = fromPath ?? idFromBody(body)
  const t = now()

  await c.get('db').batch([
    c
      .get('db')
      .prepare(
        `INSERT INTO audit_events (id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id(),
        workspace.id,
        c.get('identity').userId,
        `${targetType}.${action}`,
        targetType,
        targetId,
        // Record payloads can be large; the log keeps the shape, not the bytes.
        JSON.stringify({ method, path: c.req.path, status: c.res.status }),
        t,
      ),
  ])

  const event = `${targetType}.${PAST[action] ?? ''}`
  if (!isWebhookEvent(event)) return

  const record = body?.[targetType] ?? body ?? {}
  const payload = JSON.stringify({ event, targetType, targetId, data: record })
  await enqueueWebhooks(
    c.get('db'),
    workspace.id,
    event,
    // A truncated payload is worse than none: drop it rather than send half.
    payload.length <= 16_000 ? { event, targetType, targetId, data: record } : { event, targetType, targetId },
    t,
  )
}
