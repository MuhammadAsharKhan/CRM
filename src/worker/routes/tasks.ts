import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, hasForeignLink, invalidAssignee } from '../assignment'
import { forbidRecord } from '../permissions'
import { TASK_SELECT, id, mapTask, now } from '../db'
import type { AppContext } from '../env'
import { readPaging } from '../../shared/pagination'
import { parseTask } from '../../shared/schemas'
import { hardDelete, softDelete } from './trash'
import { segmentParams } from './segments'

export const tasks = new Hono<AppContext>()

const STATUS = new Set(['open', 'done', 'all'])

tasks.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = await segmentParams(c, 'tasks')
  const paging = readPaging(params)
  const status = STATUS.has(params.get('status') ?? '') ? (params.get('status') as string) : 'all'
  const q = (params.get('q') ?? '').trim()
  const contactId = params.get('contactId')
  const dealId = params.get('dealId')

  const where: string[] = ['t.deleted_at IS NULL']
  const binds: unknown[] = [workspaceId]
  if (status === 'open') where.push('t.done_at IS NULL')
  if (status === 'done') where.push('t.done_at IS NOT NULL')
  if (contactId) {
    where.push('t.contact_id = ?')
    binds.push(contactId)
  }
  if (dealId) {
    where.push('t.deal_id = ?')
    binds.push(dealId)
  }
  if (q) {
    where.push('t.title LIKE ?')
    binds.push(`%${q.replace(/[%_]/g, '')}%`)
  }
  const assignee = assigneeFilter(params.get('assignee'), c.get('identity').userId, 't.assignee_id')
  if (assignee) {
    where.push(assignee.sql)
    if (assignee.bind) binds.push(assignee.bind)
  }
  // The workspace predicate lives in the SQL text, not in a list the compiler
  // cannot see: scripts/check-tenant-sql.mjs verifies every such statement.
  const clause = where.length ? ` AND ${where.join(' AND ')}` : ''

  const [rows, count] = await db.batch([
    db
      .prepare(
        `${TASK_SELECT} WHERE t.workspace_id = ?${clause}
         ORDER BY t.done_at IS NOT NULL, t.due_at IS NULL, t.due_at ASC, t.created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE t.workspace_id = ?${clause}`).bind(...binds),
  ])
  const total = Number((count.results[0] as { n: number }).n)
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapTask),
    total,
    page: paging.page,
    pageSize: paging.pageSize,
    hasMore: paging.offset + rows.results.length < total,
  })
})

tasks.post('/', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseTask(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const title = input.title ?? ''
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (await hasForeignLink(db, workspaceId, [
    { table: 'contacts', id: input.contactId },
    { table: 'deals', id: input.dealId },
  ])) {
    return fail(c, 'cross_workspace_link', 'That contact or deal belongs to another workspace.', 400)
  }

  const result = await idempotent(c, 'tasks.create', async () => {
    const taskId = id()
    await db
      .prepare(
        `INSERT INTO tasks (id, workspace_id, title, due_at, done_at, contact_id, deal_id, assignee_id, created_by, updated_by, created_at)
         VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        taskId,
        workspaceId,
        title,
        input.dueAt ?? null,
        input.contactId ?? null,
        input.dealId ?? null,
        input.assigneeId ?? null,
        userId,
        userId,
        now(),
      )
      .run()
    const row = await db.prepare(`${TASK_SELECT} WHERE t.workspace_id = ? AND t.id = ?`).bind(workspaceId, taskId).first()
    return { status: 201, body: { task: mapTask(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

tasks.patch('/:id', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const taskId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseTask(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM tasks WHERE workspace_id = ? AND id = ?`).bind(workspaceId, taskId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (await hasForeignLink(db, workspaceId, [
    { table: 'contacts', id: input.contactId },
    { table: 'deals', id: input.dealId },
  ])) {
    return fail(c, 'cross_workspace_link', 'That contact or deal belongs to another workspace.', 400)
  }
  const title = input.title ?? (existing.title as string)
  if (!title) return fail(c, 'validation_error', 'Title is required.', 400, { title: 'Required.' })
  const doneAt = input.done === undefined ? (existing.done_at as number | null) : input.done ? now() : null
  await db
    .prepare(
      `UPDATE tasks SET title = ?, due_at = ?, done_at = ?, contact_id = ?, deal_id = ?, assignee_id = ?, updated_by = ? WHERE workspace_id = ? AND id = ?`,
    )
    .bind(
      title,
      input.dueAt === undefined ? (existing.due_at as number | null) : input.dueAt,
      doneAt,
      input.contactId === undefined ? (existing.contact_id as string | null) : input.contactId,
      input.dealId === undefined ? (existing.deal_id as string | null) : input.dealId,
      input.assigneeId === undefined ? (existing.assignee_id as string | null) : input.assigneeId,
      userId,
      workspaceId,
      taskId,
    )
    .run()
  const row = await db.prepare(`${TASK_SELECT} WHERE t.workspace_id = ? AND t.id = ?`).bind(workspaceId, taskId).first()
  return privateJson(c, { task: mapTask(row as Record<string, unknown>) })
})

tasks.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const taskId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM tasks WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, taskId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  if (c.req.query('hard') === 'true') return hardDelete(c, 'tasks', taskId)
  const deletedAt = await softDelete(db, workspaceId, 'tasks', taskId)
  // Deleting twice is the same outcome, so a missing row is still 200.
  return privateJson(c, { ok: true, deletedAt })
})
