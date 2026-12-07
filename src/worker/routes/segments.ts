// Saved segments: a named set of list filters.
//
// A segment stores filter *values* under a fixed, per-entity key list
// (`SEGMENT_FILTER_KEYS`). `?segment=<id>` on a list route copies those values
// into the same query-string params the list already understands, so a saved
// filter goes through exactly the same builder — no JSON reaches SQL.

import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { roleCan } from '../permissions'
import { SEGMENT_ENTITIES, parseSegment, type SegmentEntity } from '../../shared/schemas'

export interface SegmentRow {
  id: string
  workspace_id: string
  user_id: string | null
  entity: SegmentEntity
  name: string
  filter_json: string
  is_shared: number
  created_at: number
  updated_at: number
}

function mapSegment(row: SegmentRow, userId: string | null) {
  let filters: Record<string, string> = {}
  try {
    const parsed: unknown = JSON.parse(row.filter_json)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      filters = Object.fromEntries(Object.entries(parsed as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
    }
  } catch {
    /* an unreadable filter is treated as empty, never as a crash */
  }
  return {
    id: row.id,
    name: row.name,
    entity: row.entity,
    filters,
    isShared: Number(row.is_shared) === 1,
    mine: row.user_id !== null && row.user_id === userId,
    createdBy: row.user_id,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

/**
 * The query string a list route should use: the caller's own params, with a
 * saved segment's values filled in for anything they did not set themselves.
 * Answers the original params when the id is unknown, another entity's, or
 * somebody else's private segment.
 */
export async function segmentParams(c: Context<AppContext>, entity: SegmentEntity): Promise<URLSearchParams> {
  const params = new URL(c.req.url).searchParams
  const segmentId = params.get('segment')
  if (!segmentId) return params
  const row = await c
    .get('db')
    .prepare(`SELECT id, workspace_id, user_id, entity, name, filter_json, is_shared, created_at, updated_at FROM saved_segments WHERE workspace_id = ? AND id = ?`)
    .bind(c.get('workspace').id, segmentId)
    .first<SegmentRow>()
  if (!row || row.entity !== entity) return params
  const userId = c.get('identity').userId
  if (Number(row.is_shared) !== 1 && row.user_id !== null && row.user_id !== userId) return params

  let filters: unknown = {}
  try {
    filters = JSON.parse(row.filter_json)
  } catch {
    return params
  }
  if (!filters || typeof filters !== 'object' || Array.isArray(filters)) return params

  const next = new URLSearchParams(params)
  for (const [key, value] of Object.entries(filters as Record<string, unknown>)) {
    if (!next.has(key)) next.set(key, String(value))
  }
  return next
}

export const segments = new Hono<AppContext>()

segments.get('/', async (c) => {
  const entity = c.req.query('entity')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const where: string[] = ['(is_shared = 1 OR user_id = ?)']
  const binds: unknown[] = [workspaceId, userId]
  if (entity && (SEGMENT_ENTITIES as readonly string[]).includes(entity)) {
    where.push('entity = ?')
    binds.push(entity)
  }
  const rows = await c
    .get('db')
    .prepare(`SELECT * FROM saved_segments WHERE workspace_id = ? AND ${where.join(' AND ')} ORDER BY entity, name LIMIT 200`)
    .bind(...binds)
    .all<SegmentRow>()
  return privateJson(c, { items: rows.results.map((row) => mapSegment(row, userId)) })
})

segments.post('/', async (c) => {
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseSegment(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value
  if (!value.name || !value.entity) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { name: 'Required.' })

  const role = c.get('workspace').role
  const shared = value.isShared === true
  if (shared && !roleCan(role, 'manage_settings')) {
    return fail(c, 'forbidden', 'Only owners and admins can share a segment with the workspace.', 403)
  }

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const segmentId = id()
  const t = now()
  await db
    .prepare(
      `INSERT INTO saved_segments (id, workspace_id, user_id, entity, name, filter_json, is_shared, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(segmentId, workspaceId, shared ? null : userId, value.entity, value.name, JSON.stringify(value.filters ?? {}), shared ? 1 : 0, t, t)
    .run()
  const row = await db.prepare(`SELECT * FROM saved_segments WHERE workspace_id = ? AND id = ?`).bind(workspaceId, segmentId).first<SegmentRow>()
  return privateJson(c, { segment: mapSegment(row as SegmentRow, userId) }, 201)
})

segments.patch('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const row = await db.prepare(`SELECT * FROM saved_segments WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('id')).first<SegmentRow>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const role = c.get('workspace').role
  const isShared = Number(row.is_shared) === 1
  const admin = roleCan(role, 'manage_settings')
  if (!(row.user_id === userId || (isShared && admin))) return fail(c, 'not_found', 'Not found.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseSegment(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value
  if (value.isShared === true && !admin) return fail(c, 'forbidden', 'Only owners and admins can share a segment.', 403)

  await db
    .prepare(
      `UPDATE saved_segments SET name = ?, filter_json = ?, is_shared = ?, updated_at = ?
       WHERE workspace_id = ? AND id = ?`,
    )
    .bind(
      value.name ?? row.name,
      value.filters !== undefined ? JSON.stringify(value.filters) : row.filter_json,
      value.isShared === undefined ? row.is_shared : value.isShared ? 1 : 0,
      now(),
      workspaceId,
      row.id,
    )
    .run()
  const updated = await db.prepare(`SELECT * FROM saved_segments WHERE workspace_id = ? AND id = ?`).bind(workspaceId, row.id).first<SegmentRow>()
  return privateJson(c, { segment: mapSegment(updated as SegmentRow, userId) })
})

segments.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const row = await db.prepare(`SELECT user_id, is_shared FROM saved_segments WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('id')).first<{ user_id: string | null; is_shared: number }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const admin = roleCan(c.get('workspace').role, 'manage_settings')
  if (!(row.user_id === userId || (Number(row.is_shared) === 1 && admin))) return fail(c, 'not_found', 'Not found.', 404)
  await db.prepare(`DELETE FROM saved_segments WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})
