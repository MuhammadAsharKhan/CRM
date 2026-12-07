import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, hasForeignLink, invalidAssignee } from '../assignment'
import { checkCustomData, customFieldDefinitions, customFilterSql, mergeCustomData } from '../custom-fields'
import { forbidRecord } from '../permissions'
import { bulkAssign } from './assign'
import { ACTIVITY_SELECT, CONTACT_SELECT, DEAL_SELECT, hueFor, id, mapActivity, mapContact, mapDeal, mapFile, now } from '../db'
import type { AppContext } from '../env'
import { CONTACT_STATUSES } from '../../shared/types'
import { readPaging } from '../../shared/pagination'
import { parseContact } from '../../shared/schemas'
import { hardDelete, softDelete } from './trash'
import { segmentParams } from './segments'

export const contacts = new Hono<AppContext>()

contacts.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  // A saved segment (`?segment=<id>`) is expanded into the same parameters the
  // list reads, so it behaves exactly like typing those filters by hand.
  const params = await segmentParams(c, 'contacts')
  const q = (params.get('q') ?? '').trim()
  const status = params.get('status')
  const companyId = params.get('companyId')
  const sort = params.get('sort') === 'name' ? 'c.last_name ASC, c.first_name ASC' : 'c.last_activity_at DESC'
  const paging = readPaging(params)

  const where: string[] = ['c.workspace_id = ?', 'c.deleted_at IS NULL']
  const binds: unknown[] = [workspaceId]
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
  // `?cf.<key>=value` filters on a workspace-defined field. Only defined keys
  // become SQL, and every value is bound.
  const definitions = await customFieldDefinitions(db, workspaceId, 'contact')
  for (const predicate of customFilterSql(definitions, 'contact', params, 'c')) {
    where.push(predicate.sql)
    binds.push(predicate.bind)
  }

  const clause = where.join(' AND ')
  const [rows, count] = await db.batch([
    db.prepare(`${CONTACT_SELECT} WHERE ${clause} ORDER BY ${sort} LIMIT ? OFFSET ?`).bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.workspace_id = c.workspace_id WHERE ${clause}`).bind(...binds),
  ])
  const total = Number((count.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapContact),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < total,
    customFields: definitions,
  })
})

// Bulk assign: one request, at most 200 records, all inside the caller's workspace.
contacts.post('/assign', (c) => bulkAssign(c, 'contacts'))

contacts.get('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const contactId = c.req.param('id')
  const [row, activities, deals, files, activityCount] = await db.batch([
    db.prepare(`${CONTACT_SELECT} WHERE c.workspace_id = ? AND c.id = ? AND c.deleted_at IS NULL`).bind(workspaceId, contactId),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ? AND a.contact_id = ? AND a.deleted_at IS NULL ORDER BY a.created_at DESC LIMIT 50`).bind(workspaceId, contactId),
    db.prepare(`${DEAL_SELECT} WHERE d.workspace_id = ? AND d.contact_id = ? AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`).bind(workspaceId, contactId),
    db.prepare(`SELECT * FROM files WHERE workspace_id = ? AND contact_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`).bind(workspaceId, contactId),
    db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE workspace_id = ? AND contact_id = ? AND deleted_at IS NULL`).bind(workspaceId, contactId),
  ])
  const contact = row.results[0]
  if (!contact) return fail(c, 'not_found', 'Not found.', 404)
  return privateJson(c, {
    contact: mapContact(contact as Record<string, unknown>),
    activities: (activities.results as Record<string, unknown>[]).map(mapActivity),
    activityTotal: Number((activityCount.results[0] as { n: number }).n),
    deals: (deals.results as Record<string, unknown>[]).map(mapDeal),
    files: (files.results as Record<string, unknown>[]).map(mapFile),
    customFields: await customFieldDefinitions(db, workspaceId, 'contact'),
  })
})

contacts.post('/', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseContact(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const body = parsed.value
  const firstName = body.firstName ?? ''
  const lastName = body.lastName ?? ''
  const deniedAssignee = await invalidAssignee(c, body.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (body.companyId && (await hasForeignLink(db, workspaceId, [{ table: 'companies', id: body.companyId }]))) {
    return fail(c, 'cross_workspace_link', 'That company belongs to another workspace.', 400)
  }
  const custom = await checkCustomData(db, workspaceId, 'contact', body.customData ?? {})
  if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)

  const result = await idempotent(c, 'contacts.create', async () => {
    const contactId = id()
    const t = now()
    await db.batch([
      db
        .prepare(
          `INSERT INTO contacts (id, workspace_id, company_id, assignee_id, first_name, last_name, email, phone, title, status, hue, last_activity_at, custom_data, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          contactId,
          workspaceId,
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
          JSON.stringify(custom.value),
          userId,
          userId,
          t,
          t,
        ),
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, company_id, actor_id, created_at)
           VALUES (?, ?, 'created', ?, ?, ?, ?, ?)`,
        )
        .bind(id(), workspaceId, 'Contact created', contactId, body.companyId ?? null, userId, t),
    ])
    const row = await db.prepare(`${CONTACT_SELECT} WHERE c.workspace_id = ? AND c.id = ? AND c.deleted_at IS NULL`).bind(workspaceId, contactId).first()
    return { status: 201, body: { contact: mapContact(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

contacts.patch('/:id', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const contactId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseContact(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM contacts WHERE workspace_id = ? AND id = ?`).bind(workspaceId, contactId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (input.companyId && (await hasForeignLink(db, workspaceId, [{ table: 'companies', id: input.companyId }]))) {
    return fail(c, 'cross_workspace_link', 'That company belongs to another workspace.', 400)
  }

  let customJson = JSON.stringify(existing.custom_data ?? '{}')
  if (input.customData !== undefined) {
    const custom = await checkCustomData(db, workspaceId, 'contact', input.customData)
    if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)
    customJson = JSON.stringify(mergeCustomData(existing.custom_data, custom.value))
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
      `UPDATE contacts SET first_name = ?, last_name = ?, email = ?, phone = ?, title = ?, status = ?, company_id = ?, assignee_id = ?, custom_data = ?, updated_by = ?, updated_at = ?
       WHERE workspace_id = ? AND id = ?`,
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
      customJson,
      userId,
      now(),
      workspaceId,
      contactId,
    )
    .run()
  const row = await db.prepare(`${CONTACT_SELECT} WHERE c.workspace_id = ? AND c.id = ? AND c.deleted_at IS NULL`).bind(workspaceId, contactId).first()
  return privateJson(c, { contact: mapContact(row as Record<string, unknown>) })
})

contacts.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const contactId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM contacts WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, contactId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  // `?hard=true` is the one irreversible path: owner only, and only once the row
  // is already in the trash. Everything else is a reversible soft delete.
  if (c.req.query('hard') === 'true') return hardDelete(c, 'contacts', contactId)
  const deletedAt = await softDelete(db, workspaceId, 'contacts', contactId)
  if (deletedAt !== null) {
    // A deleted contact must not leave dangling links on live records; the task
    // and deal stay, they just stop pointing at somebody who is in the trash.
    await db.batch([
      db.prepare(`UPDATE tasks SET contact_id = NULL WHERE workspace_id = ? AND contact_id = ?`).bind(workspaceId, contactId),
      db.prepare(`UPDATE deals SET contact_id = NULL WHERE workspace_id = ? AND contact_id = ?`).bind(workspaceId, contactId),
    ])
  }
  // Deleting twice is the same outcome, so a missing row is still 200.
  return privateJson(c, { ok: true, deletedAt })
})
