import { Hono } from 'hono'

import { privateJson } from '../auth'
import { ACTIVITY_SELECT, id, mapActivity, now } from '../db'
import type { AppContext } from '../env'
import { readPaging } from '../../shared/pagination'

export const activities = new Hono<AppContext>()

const KINDS = new Set(['note', 'call', 'email', 'meeting'])

// Paginated timeline for one record. Detail endpoints return the first page;
// this is how the UI asks for the rest.
activities.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const params = new URL(c.req.url).searchParams
  const contactId = params.get('contactId')
  const dealId = params.get('dealId')
  const companyId = params.get('companyId')
  if (!contactId && !dealId && !companyId) {
    return c.json({ error: 'Filter by contactId, dealId or companyId.' }, 400)
  }
  const paging = readPaging(params, 50)
  const where = ['a.owner_sub = ?']
  const binds: unknown[] = [owner]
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
  const clause = where.join(' AND ')
  const [rows, count] = await db.batch([
    db
      .prepare(`${ACTIVITY_SELECT} WHERE ${clause} ORDER BY a.created_at DESC LIMIT ? OFFSET ?`)
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM activities a WHERE ${clause}`).bind(...binds),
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
  const owner = c.get('user').sub
  const input = await c.req.json<{ kind?: string; body?: string; contactId?: string | null; dealId?: string | null }>()
  const body = input.body?.trim().slice(0, 2000)
  if (!body) return c.json({ error: 'Write something first.' }, 400)
  const kind = KINDS.has(input.kind ?? '') ? (input.kind as string) : 'note'
  const t = now()
  const activityId = id()
  let companyId: string | null = null
  if (input.contactId) {
    const contact = await db.prepare(`SELECT company_id FROM contacts WHERE owner_sub = ? AND id = ?`).bind(owner, input.contactId).first<{ company_id: string | null }>()
    if (!contact) return c.json({ error: 'Not found.' }, 404)
    companyId = contact.company_id
  } else if (input.dealId) {
    const deal = await db.prepare(`SELECT company_id FROM deals WHERE owner_sub = ? AND id = ?`).bind(owner, input.dealId).first<{ company_id: string | null }>()
    if (!deal) return c.json({ error: 'Not found.' }, 404)
    companyId = deal.company_id
  }
  const statements = [
    db
      .prepare(`INSERT INTO activities (id, owner_sub, kind, body, contact_id, deal_id, company_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(activityId, owner, kind, body, input.contactId || null, input.dealId || null, companyId, t),
  ]
  if (input.contactId) statements.push(db.prepare(`UPDATE contacts SET last_activity_at = ? WHERE owner_sub = ? AND id = ?`).bind(t, owner, input.contactId))
  await db.batch(statements)
  const row = await db.prepare(`${ACTIVITY_SELECT} WHERE a.owner_sub = ? AND a.id = ?`).bind(owner, activityId).first()
  return privateJson(c, { activity: mapActivity(row as Record<string, unknown>) }, 201)
})

activities.delete('/:id', async (c) => {
  await c.get('db').prepare(`DELETE FROM activities WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})
