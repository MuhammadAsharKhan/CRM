import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { hasForeignLink } from '../assignment'
import { forbidRecord } from '../permissions'
import { ACTIVITY_SELECT, id, mapActivity, now } from '../db'
import type { AppContext } from '../env'
import { readPaging } from '../../shared/pagination'
import { parseActivity } from '../../shared/schemas'
import { memberName } from '../email'
import { notifyMentions } from '../notification'
import { stopEnrollments } from '../sequences'
import { hardDelete, softDelete } from './trash'

export const activities = new Hono<AppContext>()

// Paginated timeline for one record. Detail endpoints return the first page;
// this is how the UI asks for the rest.
activities.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = new URL(c.req.url).searchParams
  const contactId = params.get('contactId')
  const dealId = params.get('dealId')
  const companyId = params.get('companyId')
  if (!contactId && !dealId && !companyId) {
    return fail(c, 'validation_error', 'Filter by contactId, dealId or companyId.', 400)
  }
  const paging = readPaging(params, 50)
  const where: string[] = ['a.deleted_at IS NULL']
  const binds: unknown[] = [workspaceId]
  if (contactId) {
    where.push('a.contact_id = ?')
    binds.push(contactId)
  }
  if (dealId) {
    where.push('a.deal_id = ?')
    binds.push(dealId)
  }
  if (companyId) {
    where.push('a.company_id = ?')
    binds.push(companyId)
  }
  const clause = where.length ? ` AND ${where.join(' AND ')}` : ''
  const [rows, count] = await db.batch([
    db
      .prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ?${clause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`)
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM activities a WHERE a.workspace_id = ?${clause}`).bind(...binds),
  ])
  const total = Number((count.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapActivity),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < total,
  })
})

activities.post('/', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseActivity(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const { kind, body, contactId, dealId, direction } = parsed.value

  const result = await idempotent(c, 'activities.create', async () => {
    const t = now()
    const activityId = id()
    let companyId: string | null = null
    if (contactId) {
      const contact = await db.prepare(`SELECT company_id FROM contacts WHERE workspace_id = ? AND id = ?`).bind(workspaceId, contactId).first<{ company_id: string | null }>()
      if (!contact) return { status: 404, body: { error: 'not_found', message: 'Not found.' } }
      companyId = contact.company_id
    } else if (dealId) {
      const deal = await db.prepare(`SELECT company_id FROM deals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, dealId).first<{ company_id: string | null }>()
      if (!deal) return { status: 404, body: { error: 'not_found', message: 'Not found.' } }
      companyId = deal.company_id
    }
    if (
      await hasForeignLink(db, workspaceId, [
        { table: 'contacts', id: contactId },
        { table: 'deals', id: dealId },
      ])
    ) {
      return { status: 400, body: { error: 'cross_workspace_link', message: 'That contact or deal belongs to another workspace.' } }
    }
    const statements = [
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, direction, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(activityId, workspaceId, kind, body, contactId, dealId, companyId, userId, direction, t),
    ]
    if (contactId) statements.push(db.prepare(`UPDATE contacts SET last_activity_at = ? WHERE workspace_id = ? AND id = ?`).bind(t, workspaceId, contactId))
    // Any activity on a deal is attention: it is no longer rotting.
    if (dealId) statements.push(db.prepare(`UPDATE deals SET rot_flagged_at = NULL WHERE workspace_id = ? AND id = ?`).bind(workspaceId, dealId))
    await db.batch(statements)

    // An inbound email is a reply: every live cadence for that contact stops.
    if (direction === 'in' && contactId) await stopEnrollments(db, workspaceId, { contactId }, 'The contact replied')

    // The activity is already saved; a failed notification must not undo that.
    let mentioned = 0
    try {
      mentioned = await notifyMentions(db, {
        workspaceId,
        actorId: userId,
        actorName: (await memberName(db, workspaceId, userId)) || 'A teammate',
        body,
        link: contactId ? `/contacts/${contactId}` : dealId ? `/deals?deal=${dealId}` : null,
      })
    } catch (error) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          event: 'bookkeeping_failed',
          requestId: c.get('requestId'),
          path: c.req.path,
          message: error instanceof Error ? error.message : String(error),
        }),
      )
    }

    const row = await db.prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ? AND a.id = ?`).bind(workspaceId, activityId).first()
    return { status: 201, body: { activity: mapActivity(row as Record<string, unknown>), mentioned } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

activities.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const activityId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT actor_id FROM activities WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, activityId)
    .first<{ actor_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  if (c.req.query('hard') === 'true') return hardDelete(c, 'activities', activityId)
  const deletedAt = await softDelete(db, workspaceId, 'activities', activityId)
  // Deleting twice is the same outcome, so a missing row is still 200.
  return privateJson(c, { ok: true, deletedAt })
})
