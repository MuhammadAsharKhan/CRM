import { Hono } from 'hono'

import { privateJson } from '../auth'
import { id, mapWebhook, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { FREE_LIMITS, planLimit } from '../limits'
import { forbidUnless } from '../permissions'
import { webhookUrlProblem } from '../webhooks'
import { parseWebhook } from '../../shared/schemas'

function secret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const webhooks = new Hono<AppContext>()

webhooks.get('/', async (c) => {
  const rows = await c
    .get('db')
    .prepare(`SELECT id, url, events, active, created_at FROM webhooks WHERE workspace_id = ? ORDER BY created_at DESC`)
    .bind(c.get('workspace').id)
    .all()
  return privateJson(c, { items: (rows.results as Record<string, unknown>[]).map(mapWebhook) })
})

webhooks.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseWebhook(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value as Required<typeof parsed.value>

  const problem = webhookUrlProblem(value.url)
  if (problem) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { url: problem })

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const used = Number((await db.prepare(`SELECT COUNT(*) AS n FROM webhooks WHERE workspace_id = ?`).bind(workspaceId).first<{ n: number }>())?.n ?? 0)
  if (used >= FREE_LIMITS.webhooks) {
    return planLimit(c, {
      metric: 'webhooks',
      limit: FREE_LIMITS.webhooks,
      used,
      message: `The free plan allows ${FREE_LIMITS.webhooks} webhooks per workspace. Delete one to add another.`,
    })
  }

  const key = secret()
  const t = now()
  const webhookId = id()
  await c
    .get('db')
    .prepare(
      `INSERT INTO webhooks (id, workspace_id, url, events, secret, active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(webhookId, c.get('workspace').id, value.url, JSON.stringify(value.events), key, value.active ? 1 : 0, t, t)
    .run()

  const row = await c.get('db').prepare(`SELECT id, url, events, active, created_at FROM webhooks WHERE workspace_id = ? AND id = ?`).bind(c.get('workspace').id, webhookId).first()
  // The signing secret is shown once, here; it is never listed again.
  return privateJson(c, { webhook: { ...mapWebhook(row as Record<string, unknown>), secret: key } }, 201)
})

webhooks.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const existing = await db
    .prepare(`SELECT id, url, events, active FROM webhooks WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, c.req.param('id'))
    .first<{ id: string; url: string; events: string; active: number }>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseWebhook(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value

  if (value.url) {
    const problem = webhookUrlProblem(value.url)
    if (problem) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { url: problem })
  }

  await db
    .prepare(`UPDATE webhooks SET url = ?, events = ?, active = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
    .bind(
      value.url ?? existing.url,
      value.events ? JSON.stringify(value.events) : existing.events,
      (value.active ?? Number(existing.active) === 1) ? 1 : 0,
      now(),
      workspaceId,
      existing.id,
    )
    .run()

  const row = await db.prepare(`SELECT id, url, events, active, created_at FROM webhooks WHERE workspace_id = ? AND id = ?`).bind(workspaceId, existing.id).first()
  return privateJson(c, { webhook: mapWebhook(row as Record<string, unknown>) })
})

webhooks.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  await c.get('db').prepare(`DELETE FROM webhooks WHERE workspace_id = ? AND id = ?`).bind(c.get('workspace').id, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})

/** Queues one `ping` delivery so the endpoint and its signature can be checked. */
webhooks.post('/:id/test', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const hook = await db.prepare(`SELECT id FROM webhooks WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('id')).first<{ id: string }>()
  if (!hook) return fail(c, 'not_found', 'Not found.', 404)

  const t = now()
  await db
    .prepare(
      `INSERT INTO webhook_deliveries (id, workspace_id, webhook_id, event, payload, attempts, next_attempt_at, status, last_error, created_at, updated_at)
       VALUES (?, ?, ?, 'ping', ?, 0, ?, 'pending', NULL, ?, ?)`,
    )
    .bind(id(), workspaceId, hook.id, JSON.stringify({ event: 'ping', targetType: 'webhook', targetId: hook.id }), t, t, t)
    .run()

  return privateJson(c, { queued: true })
})
