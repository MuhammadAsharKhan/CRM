import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, hasForeignLink, invalidAssignee } from '../assignment'
import { forbidRecord, forbidUnless } from '../permissions'
import { ACTIVITY_SELECT, CONTACT_SELECT, DEAL_SELECT, hueFor, id, mapActivity, mapContact, mapDeal, mapFile, now } from '../db'
import type { AppContext } from '../env'
import { CONTACT_STATUSES } from '../../shared/types'
import { readPaging } from '../../shared/pagination'
import { parseContact } from '../../shared/schemas'

export const contacts = new Hono<AppContext>()

contacts.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const q = (c.req.query('q') ?? '').trim()
  const status = c.req.query('status')
  const companyId = c.req.query('companyId')
  const sort = c.req.query('sort') === 'name' ? 'c.last_name ASC, c.first_name ASC' : 'c.last_activity_at DESC'
  const paging = readPaging(new URL(c.req.url).searchParams)

  const where: string[] = ['c.owner_sub = ?']
  const binds: unknown[] = [owner]
  if (q) {
    where.push(`(c.first_name || ' ' || c.last_name LIKE ? OR c.email LIKE ? OR co.name LIKE ?)`)
    const like = `%${q.replace(/[%_]/g, '')}%`
    binds.push(like, like, like)
  }
  if (status && CONTACT_STATUSES.includes(status as never)) {
    where.push('c.status = ?')
    binds.push(status)
  }
  if (companyId) {
    where.push('c.company_id = ?')
    binds.push(companyId)
  }
  const assignee = assigneeFilter(c.req.query('assignee') ?? null, c.get('identity').userId, 'c.assignee_id')
  if (assignee) {
    where.push(assignee.sql)
    if (assignee.bind) binds.push(assignee.bind)
  }
  const clause = where.join(' AND ')
  const [rows, count] = await db.batch([
    db.prepare(`${CONTACT_SELECT} WHERE ${clause} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub WHERE ${clause}`).bind(...binds),
  ])
  const total = Number((count.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapContact),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < total,
  })
})

// Bulk assign: one request, at most 200 records, all inside the caller's workspace.
contacts.post('/assign', async (c) => {
  const denied = forbidUnless(c, 'assign')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = json.body as { ids?: unknown; assigneeId?: unknown }
  const ids = Array.isArray(body.ids) ? body.ids.filter((value): value is string => typeof value === 'string' && value.length <= 64) : []
  if (!ids.length || ids.length > 200) return fail(c, 'validation_error', 'Choose between 1 and 200 records.', 400, { ids: '1–200 ids.' })
  if (body.assigneeId !== null && body.assigneeId !== undefined && typeof body.assigneeId !== 'string') {
    return fail(c, 'validation_error', 'Invalid assignee.', 400, { assigneeId: 'Invalid assignee.' })
  }
  const assigneeId = (body.assigneeId as string | null | undefined) ?? null
  const deniedAssignee = await invalidAssignee(c, assigneeId)
  if (deniedAssignee) return deniedAssignee

  const db = c.get('db')
  const owner = c.get('user').sub
  const workspaceId = c.get('workspace').id
  const placeholders = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT created_by, assignee_id FROM contacts WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`)
    .bind(owner, workspaceId, ...ids)
    .all<{ created_by: string | null; assignee_id: string | null }>()
  for (const row of rows.results) {
    const recordDenied = forbidRecord(c, 'update', row)
    if (recordDenied) return recordDenied
  }
  await db
    .prepare(`UPDATE contacts SET assignee_id = ?, updated_by = ?, updated_at = ? WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`)
    .bind(assigneeId, c.get('identity').userId, now(), owner, workspaceId, ...ids)
    .run()
  return privateJson(c, { ok: true, updated: rows.results.length })
})

contacts.get('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const contactId = c.req.param('id')
  const [row, activities, deals, files, activityCount] = await db.batch([
    db.prepare(`${CONTACT_SELECT} WHERE c.owner_sub = ? AND c.id = ?`).bind(owner, contactId),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.owner_sub = ? AND a.contact_id = ? ORDER BY a.created_at DESC LIMIT 50`).bind(owner, contactId),
    db.prepare(`${DEAL_SELECT} WHERE d.owner_sub = ? AND d.contact_id = ? ORDER BY d.updated_at DESC`).bind(owner, contactId),
    db.prepare(`SELECT * FROM files WHERE owner_sub = ? AND contact_id = ? ORDER BY created_at DESC`).bind(owner, contactId),
    db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId),
  ])
  const contact = row.results[0]
  if (!contact) return fail(c, 'not_found', 'Not found.', 404)
  return privateJson(c, {
    contact: mapContact(contact as Record<string, unknown>),
    activities: (activities.results as Record<string, unknown>[]).map(mapActivity),
    activityTotal: Number((activityCount.results[0] as { n: number }).n),
    deals: (deals.results as Record<string, unknown>[]).map(mapDeal),
    files: (files.results as Record<string, unknown>[]).map(mapFile),
  })
})

contacts.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseContact(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const body = parsed.value
  const firstName = body.firstName ?? ''
  const lastName = body.lastName ?? ''
  const workspaceId = c.get('workspace').id
  const deniedAssignee = await invalidAssignee(c, body.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (body.companyId && (await hasForeignLink(c.get('db'), workspaceId, [{ table: 'companies', id: body.companyId }]))) {
    return fail(c, 'cross_workspace_link', 'That company belongs to another workspace.', 400)
  }

  const result = await idempotent(c, 'contacts.create', async () => {
    const contactId = id()
    const t = now()
    await db.batch([
      db
        .prepare(
          `INSERT INTO contacts (id, owner_sub, workspace_id, company_id, assignee_id, first_name, last_name, email, phone, title, status, hue, last_activity_at, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          contactId,
          owner,
          c.get('workspace').id,
          body.companyId ?? null,
          body.assigneeId ?? null,
          firstName,
          lastName,
          body.email ?? null,
          body.phone ?? null,
          body.title ?? null,
          body.status ?? 'lead',
          hueFor(firstName + lastName),
          t,
          owner,
          owner,
          t,
          t,
        ),
      db
        .prepare(
          `INSERT INTO activities (id, owner_sub, workspace_id, kind, body, contact_id, company_id, actor_id, created_at)
           VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?)`,
        )
        .bind(id(), owner, c.get('workspace').id, 'Contact created', contactId, body.companyId ?? null, owner, t),
    ])
    const row = await db.prepare(`${CONTACT_SELECT} WHERE c.owner_sub = ? AND c.id = ?`).bind(owner, contactId).first()
    return { status: 201, body: { contact: mapContact(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

contacts.patch('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const contactId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseContact(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM contacts WHERE owner_sub = ? AND id = ?`).bind(owner, contactId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (input.companyId && (await hasForeignLink(db, c.get('workspace').id, [{ table: 'companies', id: input.companyId }]))) {
    return fail(c, 'cross_workspace_link', 'That company belongs to another workspace.', 400)
  }
  const merged = {
    firstName: input.firstName ?? (existing.first_name as string),
    lastName: input.lastName ?? (existing.last_name as string),
    email: input.email === undefined ? (existing.email as string | null) : input.email,
    phone: input.phone === undefined ? (existing.phone as string | null) : input.phone,
    title: input.title === undefined ? (existing.title as string | null) : input.title,
    status: input.status ?? (existing.status as string),
    companyId: input.companyId === undefined ? (existing.company_id as string | null) : input.companyId,
    assigneeId: input.assigneeId === undefined ? (existing.assignee_id as string | null) : input.assigneeId,
  }
  if (!merged.firstName) return fail(c, 'validation_error', 'First name is required.', 400, { firstName: 'Required.' })
  await db
    .prepare(
      `UPDATE contacts SET first_name = ?, last_name = ?, email = ?, phone = ?, title = ?, status = ?, company_id = ?, assignee_id = ?, updated_by = ?, updated_at = ?
       WHERE owner_sub = ? AND id = ?`,
    )
    .bind(
      merged.firstName,
      merged.lastName,
      merged.email,
      merged.phone,
      merged.title,
      merged.status,
      merged.companyId,
      merged.assigneeId,
      c.get('identity').userId,
      now(),
      owner,
      contactId,
    )
    .run()
  const row = await db.prepare(`${CONTACT_SELECT} WHERE c.owner_sub = ? AND c.id = ?`).bind(owner, contactId).first()
  return privateJson(c, { contact: mapContact(row as Record<string, unknown>) })
})

contacts.delete('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const contactId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM contacts WHERE owner_sub = ? AND id = ?`)
    .bind(owner, contactId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  const keys = await db.prepare(`SELECT key FROM files WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId).all<{ key: string }>()
  await db.batch([
    db.prepare(`DELETE FROM files WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId),
    db.prepare(`DELETE FROM activities WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId),
    db.prepare(`UPDATE tasks SET contact_id = NULL WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId),
    db.prepare(`UPDATE deals SET contact_id = NULL WHERE owner_sub = ? AND contact_id = ?`).bind(owner, contactId),
    db.prepare(`DELETE FROM contacts WHERE owner_sub = ? AND id = ?`).bind(owner, contactId),
  ])
  if (c.env.FILES && keys.results.length) await c.env.FILES.delete(keys.results.map((r) => r.key))
  return privateJson(c, { ok: true })
})
