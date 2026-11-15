import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { forbidUnless } from '../permissions'
import type { Role } from '../../shared/types'

export const members = new Hono<AppContext>()

/**
 * `GET /api/members` — the people a record can be assigned to.
 *
 * Everyone in the workspace may read ids, names and roles, because assignees and
 * attribution are shown next to the data itself. Email is only returned to
 * owner/admin, who are the roles that manage members (Step 6 adds the full team
 * surface there).
 */
members.get('/', async (c) => {
  const denied = forbidUnless(c, 'view')
  if (denied) return denied
  const role = c.get('workspace').role
  const canSeeEmail = role === 'owner' || role === 'admin'
  const me = c.get('identity').userId

  const rows = await c
    .get('db')
    .prepare(
      `SELECT u.id, COALESCE(u.name, u.email, 'Unknown') AS name, m.role, u.email
       FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND m.status = 'active' AND u.status = 'active'
       ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, name`,
    )
    .bind(c.get('workspace').id)
    .all<{ id: string; name: string; role: Role; email: string | null }>()

  return privateJson(c, {
    items: rows.results.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role,
      isYou: row.id === me,
      ...(canSeeEmail ? { email: row.email } : {}),
    })),
  })
})
