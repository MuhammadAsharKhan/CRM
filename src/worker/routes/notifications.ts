import { Hono } from 'hono'

import { privateJson } from '../auth'
import { mapNotification, now } from '../db'
import type { AppContext } from '../env'
import { fail } from '../http'

/**
 * The caller's own notifications. The shell polls this every 30 seconds with the
 * newest `createdAt` it has seen, so a mention shows up within one cycle.
 */
export const notifications = new Hono<AppContext>()

notifications.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const since = Number(new URL(c.req.url).searchParams.get('since') ?? 0)
  const after = Number.isFinite(since) && since > 0 ? since : 0

  const [rows, unread] = await db.batch([
    db
      .prepare(
        `SELECT id, type, title, body, link, read_at, created_at FROM notifications
         WHERE workspace_id = ? AND user_id = ? AND created_at > ?
         ORDER BY created_at DESC LIMIT 20`,
      )
      .bind(workspaceId, userId, after),
    db
      .prepare(`SELECT COUNT(*) AS n FROM notifications WHERE workspace_id = ? AND user_id = ? AND read_at IS NULL`)
      .bind(workspaceId, userId),
  ])

  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapNotification),
    unread: Number((unread.results[0] as { n: number }).n),
  })
})

notifications.post('/read-all', async (c) => {
  const result = await c
    .get('db')
    .prepare(`UPDATE notifications SET read_at = ? WHERE workspace_id = ? AND user_id = ? AND read_at IS NULL`)
    .bind(now(), c.get('workspace').id, c.get('identity').userId)
    .run()
  return privateJson(c, { updated: Number(result.meta.changes ?? 0) })
})

notifications.post('/:id/read', async (c) => {
  const result = await c
    .get('db')
    .prepare(`UPDATE notifications SET read_at = ? WHERE workspace_id = ? AND user_id = ? AND id = ? AND read_at IS NULL`)
    .bind(now(), c.get('workspace').id, c.get('identity').userId, c.req.param('id'))
    .run()
  if (!result.meta.changes) {
    // Already read is fine; a notification that is not yours is not.
    const row = await c
      .get('db')
      .prepare(`SELECT id FROM notifications WHERE workspace_id = ? AND user_id = ? AND id = ?`)
      .bind(c.get('workspace').id, c.get('identity').userId, c.req.param('id'))
      .first<{ id: string }>()
    if (!row) return fail(c, 'not_found', 'Not found.', 404)
  }
  return privateJson(c, { ok: true })
})
