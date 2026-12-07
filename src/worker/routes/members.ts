import { Hono } from 'hono'

import { privateJson } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import type { Role } from '../../shared/types'

const ROLES: Role[] = ['owner', 'admin', 'member', 'viewer']

/** A membership in this workspace, or null; the id never comes from another tenant. */
async function membershipOf(db: D1Database, workspaceId: string, userId: string) {
  return db
    .prepare(`SELECT user_id, role, status FROM memberships WHERE workspace_id = ? AND user_id = ?`)
    .bind(workspaceId, userId)
    .first<{ user_id: string; role: Role; status: string }>()
}

/** Active owners in the workspace — the number the last-owner rule turns on. */
async function activeOwners(db: D1Database, workspaceId: string): Promise<number> {
  const row = await db
    .prepare(`SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND role = 'owner' AND status = 'active'`)
    .bind(workspaceId)
    .first<{ n: number }>()
  return Number(row?.n ?? 0)
}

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

/**
 * `PATCH /api/members/:id` — change one member's role.
 *
 * Guards, in order: the caller must manage members; nobody changes their own
 * role (no self-escalation, and an owner cannot quietly demote themselves); an
 * admin cannot touch an owner or mint one; the last owner cannot be demoted.
 */
members.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_members')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const role = (json.body as { role?: unknown })?.role
  if (typeof role !== 'string' || !ROLES.includes(role as Role)) {
    return fail(c, 'validation_error', 'Choose owner, admin, member or viewer.', 400, { role: 'Invalid role.' })
  }

  const db = c.get('db')
  const workspace = c.get('workspace')
  const targetId = c.req.param('id')
  const self = targetId === c.get('identity').userId
  const target = await membershipOf(db, workspace.id, targetId)
  if (!target || target.status !== 'active') return fail(c, 'not_found', 'Not found.', 404)
  // Nobody raises their own role, and nobody but an owner touches ownership.
  if (self && target.role !== 'owner' && role === 'owner') {
    return fail(c, 'forbidden', 'You cannot grant yourself a role.', 403)
  }
  if (workspace.role !== 'owner' && (target.role === 'owner' || role === 'owner')) {
    return fail(c, 'forbidden', 'Only an owner can change an owner or grant ownership.', 403)
  }
  // The workspace keeps at least one owner: an owner may step down or be
  // demoted only while someone else still owns it.
  if (target.role === 'owner' && role !== 'owner' && (await activeOwners(db, workspace.id)) <= 1) {
    return fail(c, 'last_owner', 'A workspace needs at least one owner. Promote someone else first.', 409)
  }

  await db
    .prepare(`UPDATE memberships SET role = ?, updated_at = ? WHERE workspace_id = ? AND user_id = ?`)
    .bind(role, now(), workspace.id, targetId)
    .run()
  return privateJson(c, { member: { id: targetId, role } })
})

/**
 * `DELETE /api/members/:id` — deactivate one member. The row and their records
 * stay; their next request no longer resolves this workspace. Because signing in
 * always provisions a personal workspace, a removed teammate lands in their own
 * space rather than being locked out; `access_revoked` is the answer when the
 * deactivated membership was their only one.
 * Admins may not remove an owner, nobody may remove themselves, and the last
 * owner stays.
 */
members.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_members')
  if (denied) return denied
  const db = c.get('db')
  const workspace = c.get('workspace')
  const targetId = c.req.param('id')
  const target = await membershipOf(db, workspace.id, targetId)
  if (!target || target.status !== 'active') return fail(c, 'not_found', 'Not found.', 404)
  if (workspace.role !== 'owner' && target.role === 'owner') {
    return fail(c, 'forbidden', 'Only an owner can remove an owner.', 403)
  }
  if (target.role === 'owner' && (await activeOwners(db, workspace.id)) <= 1) {
    return fail(c, 'last_owner', 'A workspace needs at least one owner.', 409)
  }

  await db
    .prepare(`UPDATE memberships SET status = 'deactivated', updated_at = ? WHERE workspace_id = ? AND user_id = ?`)
    .bind(now(), workspace.id, targetId)
    .run()
  return privateJson(c, { ok: true })
})
