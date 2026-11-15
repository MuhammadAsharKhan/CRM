import type { Context } from 'hono'

import type { AppContext } from '../env'
import { privateJson } from '../auth'
import { fail, readJson } from '../http'
import { now } from '../db'
import { invalidAssignee } from '../assignment'
import { forbidRecord, forbidUnless } from '../permissions'

/** The two record types that support bulk assignment (design §6). */
export type AssignTable = 'contacts' | 'deals'

const MAX_IDS = 200

/**
 * `POST /api/{contacts,deals}/assign` → `{ ok, updated }`.
 *
 * One implementation for both tables: parse and bound the ids, refuse a
 * non-member assignee, check every row against the member edit rule, then a
 * single UPDATE restricted to the caller's workspace. A member can only
 * reassign records they created or are assigned to.
 */
export async function bulkAssign(c: Context<AppContext>, table: AssignTable) {
  const denied = forbidUnless(c, 'assign')
  if (denied) return denied

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = json.body as { ids?: unknown; assigneeId?: unknown }

  const ids = Array.isArray(body.ids) ? body.ids.filter((value): value is string => typeof value === 'string' && value.length <= 64) : []
  if (!ids.length || ids.length > MAX_IDS) {
    return fail(c, 'validation_error', `Choose between 1 and ${MAX_IDS} records.`, 400, { ids: `1–${MAX_IDS} ids.` })
  }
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
    .prepare(`SELECT created_by, assignee_id FROM ${table} WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`)
    .bind(owner, workspaceId, ...ids)
    .all<{ created_by: string | null; assignee_id: string | null }>()
  for (const row of rows.results) {
    const recordDenied = forbidRecord(c, 'update', row)
    if (recordDenied) return recordDenied
  }

  // Deals carry a version for the board; bumping it keeps a stale board honest.
  const bumpVersion = table === 'deals' ? ', version = version + 1' : ''
  await db
    .prepare(
      `UPDATE ${table} SET assignee_id = ?, updated_by = ?, updated_at = ?${bumpVersion}
       WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`,
    )
    .bind(assigneeId, c.get('identity').userId, now(), owner, workspaceId, ...ids)
    .run()

  return privateJson(c, { ok: true, updated: rows.results.length })
}
