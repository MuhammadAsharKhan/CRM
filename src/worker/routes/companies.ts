import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, invalidAssignee } from '../assignment'
import { checkCustomData, customFieldDefinitions, customFilterSql, mergeCustomData } from '../custom-fields'
import { forbidRecord } from '../permissions'
import { ACTIVITY_SELECT, CONTACT_SELECT, DEAL_SELECT, hueFor, id, mapActivity, mapCompany, mapContact, mapDeal, now } from '../db'
import type { AppContext } from '../env'
import { readPaging } from '../../shared/pagination'
import { parseCompany } from '../../shared/schemas'
import { hardDelete, softDelete } from './trash'
import { segmentParams } from './segments'

export const companies = new Hono<AppContext>()

const COMPANY_SELECT = `
  SELECT co.*,
    (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.workspace_id = co.workspace_id) AS contact_count,
    (SELECT COUNT(*) FROM deals d WHERE d.company_id = co.id AND d.workspace_id = co.workspace_id AND d.stage NOT IN ('won','lost')) AS deal_count,
    (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.company_id = co.id AND d.workspace_id = co.workspace_id AND d.stage NOT IN ('won','lost')) AS open_value
  FROM companies co`

companies.get('/', async (c) => {
  const params = await segmentParams(c, 'companies')
  const q = (params.get('q') ?? '').trim()
  const workspaceId = c.get('workspace').id
  const paging = readPaging(params)
  const like = `%${q.replace(/[%_]/g, '')}%`
  const searchSql = q ? ' AND (co.name LIKE ? OR co.domain LIKE ? OR co.industry LIKE ?)' : ''
  const binds: unknown[] = q ? [workspaceId, like, like, like] : [workspaceId]
  const assignee = assigneeFilter(params.get('assignee'), c.get('identity').userId, 'co.assignee_id')
  const assigneeSql = assignee ? ` AND ${assignee.sql}` : ''
  if (assignee?.bind) binds.push(assignee.bind)
  const order = params.get('sort') === 'recent' ? 'co.updated_at DESC' : 'co.name ASC'
  const db = c.get('db')
  const definitions = await customFieldDefinitions(db, workspaceId, 'company')
  const customPredicates = customFilterSql(definitions, 'company', params, 'co')
  const customSql = customPredicates.map((predicate) => ` AND ${predicate.sql}`).join('')
  for (const predicate of customPredicates) binds.push(predicate.bind)
  const [rows, count] = await db.batch([
    db
      .prepare(
        `${COMPANY_SELECT} WHERE co.workspace_id = ? AND co.deleted_at IS NULL${searchSql}${assigneeSql}${customSql} ORDER BY ${order} LIMIT ? OFFSET ?`,
      )
      .bind(...binds, paging.pageSize, paging.offset),
    db
      .prepare(`SELECT COUNT(*) AS n FROM companies co WHERE co.workspace_id = ? AND co.deleted_at IS NULL${searchSql}${assigneeSql}${customSql}`)
      .bind(...binds),
  ])
  const total = Number((count.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapCompany),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < total,
    customFields: definitions,
  })
})

companies.get('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const companyId = c.req.param('id')
  const [row, people, deals, activities, activityCount] = await db.batch([
    db.prepare(`${COMPANY_SELECT} WHERE co.workspace_id = ? AND co.id = ? AND co.deleted_at IS NULL`).bind(workspaceId, companyId),
    db.prepare(`${CONTACT_SELECT} WHERE c.workspace_id = ? AND c.company_id = ? AND c.deleted_at IS NULL ORDER BY c.last_activity_at DESC`).bind(workspaceId, companyId),
    db.prepare(`${DEAL_SELECT} WHERE d.workspace_id = ? AND d.company_id = ? AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`).bind(workspaceId, companyId),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ? AND a.company_id = ? AND a.deleted_at IS NULL ORDER BY a.created_at DESC LIMIT 30`).bind(workspaceId, companyId),
    db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE workspace_id = ? AND company_id = ? AND deleted_at IS NULL`).bind(workspaceId, companyId),
  ])
  const company = row.results[0]
  if (!company) return fail(c, 'not_found', 'Not found.', 404)
  return privateJson(c, {
    company: mapCompany(company as Record<string, unknown>),
    contacts: (people.results as Record<string, unknown>[]).map(mapContact),
    deals: (deals.results as Record<string, unknown>[]).map(mapDeal),
    activities: (activities.results as Record<string, unknown>[]).map(mapActivity),
    activityTotal: Number((activityCount.results[0] as { n: number }).n),
    customFields: await customFieldDefinitions(db, workspaceId, 'company'),
  })
})

companies.post('/', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseCompany(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const body = parsed.value
  const name = body.name ?? ''
  const domain = body.domain ? body.domain.toLowerCase().replace(/^https?:\/\//, '') : null
  const deniedAssignee = await invalidAssignee(c, body.assigneeId)
  if (deniedAssignee) return deniedAssignee
  const custom = await checkCustomData(db, workspaceId, 'company', body.customData ?? {})
  if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)

  const result = await idempotent(c, 'companies.create', async () => {
    const companyId = id()
    const t = now()
    await db
      .prepare(
        `INSERT INTO companies (id, workspace_id, name, domain, industry, size, location, hue, assignee_id, custom_data, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        companyId,
        workspaceId,
        name,
        domain,
        body.industry ?? null,
        body.size ?? 'Unknown',
        body.location ?? null,
        hueFor(name),
        body.assigneeId ?? null,
        JSON.stringify(custom.value),
        userId,
        userId,
        t,
        t,
      )
      .run()
    const row = await db.prepare(`${COMPANY_SELECT} WHERE co.workspace_id = ? AND co.id = ? AND co.deleted_at IS NULL`).bind(workspaceId, companyId).first()
    return { status: 201, body: { company: mapCompany(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

companies.patch('/:id', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const companyId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseCompany(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM companies WHERE workspace_id = ? AND id = ?`).bind(workspaceId, companyId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  const name = input.name ?? (existing.name as string)
  const pick = (key: 'domain' | 'industry' | 'size' | 'location') =>
    input[key] === undefined ? (existing[key] as string | null) : input[key] || null
  let customJson = JSON.stringify(existing.custom_data ?? '{}')
  if (input.customData !== undefined) {
    const custom = await checkCustomData(db, workspaceId, 'company', input.customData)
    if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)
    customJson = JSON.stringify(mergeCustomData(existing.custom_data, custom.value))
  }
  await db
    .prepare(
      `UPDATE companies SET name = ?, domain = ?, industry = ?, size = ?, location = ?, assignee_id = ?, custom_data = ?, updated_by = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`,
    )
    .bind(
      name,
      pick('domain'),
      pick('industry'),
      pick('size'),
      pick('location'),
      input.assigneeId === undefined ? (existing.assignee_id as string | null) : input.assigneeId,
      customJson,
      userId,
      now(),
      workspaceId,
      companyId,
    )
    .run()
  const row = await db.prepare(`${COMPANY_SELECT} WHERE co.workspace_id = ? AND co.id = ? AND co.deleted_at IS NULL`).bind(workspaceId, companyId).first()
  return privateJson(c, { company: mapCompany(row as Record<string, unknown>) })
})

companies.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const companyId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM companies WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, companyId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  // Soft delete only: the links from contacts and deals stay intact so a restore
  // puts the company back exactly where it was.
  if (c.req.query('hard') === 'true') return hardDelete(c, 'companies', companyId)
  const deletedAt = await softDelete(db, workspaceId, 'companies', companyId)
  if (deletedAt !== null) {
    // Unlink, do not delete: the people, deals and notes stay in the workspace.
    await db.batch([
      db.prepare(`UPDATE contacts SET company_id = NULL WHERE workspace_id = ? AND company_id = ?`).bind(workspaceId, companyId),
      db.prepare(`UPDATE deals SET company_id = NULL WHERE workspace_id = ? AND company_id = ?`).bind(workspaceId, companyId),
      db.prepare(`UPDATE activities SET company_id = NULL WHERE workspace_id = ? AND company_id = ?`).bind(workspaceId, companyId),
    ])
  }
  // Deleting twice is the same outcome, so a missing row is still 200.
  return privateJson(c, { ok: true, deletedAt })
})
