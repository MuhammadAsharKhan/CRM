import { Hono } from 'hono'

import { privateJson } from '../auth'
import { TASK_SELECT, id, mapTask, now } from '../db'
import type { AppContext } from '../env'
import { readPaging } from '../../shared/pagination'

export const tasks = new Hono<AppContext>()

const STATUS = new Set(['open', 'done', 'all'])

tasks.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const params = new URL(c.req.url).searchParams
  const paging = readPaging(params)
  const status = STATUS.has(params.get('status') ?? '') ? (params.get('status') as string) : 'all'
  const q = (params.get('q') ?? '').trim()
  const contactId = params.get('contactId')
  const dealId = params.get('dealId')

  const where = ['t.owner_sub = ?']
  const binds: unknown[] = [owner]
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
  const clause = where.join(' AND ')

  const [rows, count] = await db.batch([
    db
      .prepare(
        `${TASK_SELECT} WHERE ${clause}
         ORDER BY t.done_at IS NOT NULL, t.due_at IS NULL, t.due_at ASC, t.created_at DESC LIMIT ? OFFSET ?`,
      )
      .bind(...binds, paging.pageSize, paging.offset),
    db.prepare(`SELECT COUNT(*) AS n FROM tasks t WHERE ${clause}`).bind(...binds),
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

type TaskInput = { title?: string; dueAt?: number | null; done?: boolean; contactId?: string | null; dealId?: string | null }

tasks.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const input = await c.req.json<TaskInput>()
  const title = input.title?.trim().slice(0, 160)
  if (!title) return c.json({ error: 'Title is required.' }, 400)
  const taskId = id()
  await db
    .prepare(`INSERT INTO tasks (id, owner_sub, title, due_at, done_at, contact_id, deal_id, created_at) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)`)
    .bind(taskId, owner, title, input.dueAt ?? null, input.contactId || null, input.dealId || null, now())
    .run()
  const row = await db.prepare(`${TASK_SELECT} WHERE t.owner_sub = ? AND t.id = ?`).bind(owner, taskId).first()
  return privateJson(c, { task: mapTask(row as Record<string, unknown>) }, 201)
})

tasks.patch('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const taskId = c.req.param('id')
  const input = await c.req.json<TaskInput>()
  const existing = await db.prepare(`SELECT * FROM tasks WHERE owner_sub = ? AND id = ?`).bind(owner, taskId).first<Record<string, unknown>>()
  if (!existing) return c.json({ error: 'Not found.' }, 404)
  const title = (input.title ?? (existing.title as string)).trim().slice(0, 160)
  if (!title) return c.json({ error: 'Title is required.' }, 400)
  const doneAt = input.done === undefined ? (existing.done_at as number | null) : input.done ? now() : null
  await db
    .prepare(`UPDATE tasks SET title = ?, due_at = ?, done_at = ?, contact_id = ?, deal_id = ? WHERE owner_sub = ? AND id = ?`)
    .bind(
      title,
      input.dueAt === undefined ? (existing.due_at as number | null) : input.dueAt,
      doneAt,
      input.contactId === undefined ? (existing.contact_id as string | null) : input.contactId || null,
      input.dealId === undefined ? (existing.deal_id as string | null) : input.dealId || null,
      owner,
      taskId,
    )
    .run()
  const row = await db.prepare(`${TASK_SELECT} WHERE t.owner_sub = ? AND t.id = ?`).bind(owner, taskId).first()
  return privateJson(c, { task: mapTask(row as Record<string, unknown>) })
})

tasks.delete('/:id', async (c) => {
  await c.get('db').prepare(`DELETE FROM tasks WHERE owner_sub = ? AND id = ?`).bind(c.get('user').sub, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})
