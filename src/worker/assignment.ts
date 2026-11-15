import type { Context } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'

/** Tables a record can point at; every link must stay inside one workspace. */
export type LinkTable = 'companies' | 'contacts' | 'deals'

export interface Link {
  table: LinkTable
  id: string | null | undefined
}

/** An assignee must be an active member of the workspace, not just any user id. */
export async function isActiveMember(db: D1Database, workspaceId: string, userId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND m.user_id = ? AND m.status = 'active' AND u.status = 'active'`,
    )
    .bind(workspaceId, userId)
    .first<{ ok: number }>()
  return Boolean(row)
}

/**
 * Validates `assigneeId` from a request body. Returns a 400 response when the
 * person is not an active member of this workspace, otherwise null.
 */
export async function invalidAssignee(
  c: Context<AppContext>,
  assigneeId: string | null | undefined,
): Promise<ReturnType<typeof fail> | null> {
  if (assigneeId === undefined || assigneeId === null) return null
  const ok = await isActiveMember(c.get('db'), c.get('workspace').id, assigneeId)
  return ok ? null : fail(c, 'invalid_assignee', 'That person is not an active member of this workspace.', 400, { assigneeId: 'Not a member.' })
}

/** True when one of the links points outside the caller's workspace. */
export async function hasForeignLink(db: D1Database, workspaceId: string, links: Link[]): Promise<boolean> {
  for (const link of links) {
    if (!link.id) continue
    const row = await db
      .prepare(`SELECT 1 AS ok FROM ${link.table} WHERE id = ? AND workspace_id = ?`)
      .bind(link.id, workspaceId)
      .first<{ ok: number }>()
    if (!row) return true
  }
  return false
}

/**
 * `assignee=mine|unassigned|<userId>` → an extra SQL predicate. `column` is the
 * qualified column name, e.g. `c.assignee_id`.
 */
export function assigneeFilter(param: string | null, userId: string, column: string): { sql: string; bind?: string } | null {
  if (!param) return null
  if (param === 'mine') return { sql: `${column} = ?`, bind: userId }
  if (param === 'unassigned') return { sql: `${column} IS NULL` }
  if (param.length > 64) return { sql: '1 = 0' }
  return { sql: `${column} = ?`, bind: param }
}
