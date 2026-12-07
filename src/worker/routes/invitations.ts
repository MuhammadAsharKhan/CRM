import { Hono } from 'hono'

import { privateJson, requireAuth } from '../auth'
import type { AppContext } from '../env'
import { rateLimit } from '../security'
import { fail, readJson } from '../http'
import { id, now, requireDb } from '../db'
import { FREE_LIMITS, memberCount, planLimit } from '../limits'
import { forbidUnless } from '../permissions'
import type { Role } from '../../shared/types'

/** Invitations live for a week; a stale link is refused, not silently accepted. */
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** The owner role is never handed out by invitation. */
export const INVITABLE_ROLES: Role[] = ['admin', 'member', 'viewer']
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** SHA-256 hex. Only the hash is stored, so a database leak cannot be replayed. */
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function mintToken(): string {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase()

/** True for an address an invitation can be sent to. */
export const isInviteEmail = (email: string) => EMAIL.test(email) && email.length <= 200

export interface CreatedInvitation {
  invitationId: string
  email: string
  role: Role
  expiresAt: number
  /** Returned once so the inviter can send the link; only the hash is stored. */
  token: string
}

/**
 * Issues a single-use invitation. Shared by the members API and onboarding so a
 * new workspace can invite teammates in the same request that creates it.
 * The caller owns the authorization check (owner/admin).
 */
export async function createInvitation(
  db: D1Database,
  input: { workspaceId: string; email: string; role: Role; invitedBy: string },
): Promise<CreatedInvitation> {
  const email = normalizeEmail(input.email)
  const token = mintToken()
  const tokenHash = await hashToken(token)
  const t = now()
  const expiresAt = t + INVITE_TTL_MS
  const invitationId = id()

  await db.batch([
    // One live link per address: issuing a new one retires the old one.
    db
      .prepare(`UPDATE invitations SET status = 'revoked' WHERE workspace_id = ? AND lower(email) = ? AND status = 'pending'`)
      .bind(input.workspaceId, email),
    db
      .prepare(
        `INSERT INTO invitations (id, workspace_id, email, role, token_hash, status, expires_at, invited_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .bind(invitationId, input.workspaceId, email, input.role, tokenHash, expiresAt, input.invitedBy, t),
  ])

  return { invitationId, email, role: input.role, expiresAt, token }
}

interface TokenRow {
  id: string
  workspace_id: string
  email: string
  role: Role
  status: string
  expires_at: number
  invited_by: string
}

async function findByToken(db: D1Database, token: string): Promise<TokenRow | null> {
  const hash = await hashToken(token)
  return db
    .prepare(`SELECT id, workspace_id, email, role, status, expires_at, invited_by FROM invitations WHERE token_hash = ?`)
    .bind(hash)
    .first<TokenRow>()
}

/**
 * Public invitation preview, mounted in front of the authenticated API. The
 * invitee has not signed in yet, so this is the one route that answers without
 * a token — and it returns only what the invitation page needs.
 */
export const publicInvitations = new Hono<AppContext>()

publicInvitations.use('*', requireDb)

publicInvitations.get('/:token', async (c) => {
  const token = c.req.param('token')
  if (!token || token.length > 200) return fail(c, 'not_found', 'That invitation does not exist.', 404)
  const row = await c
    .get('db')
    .prepare(
      `SELECT i.email, i.role, i.status, i.expires_at, w.name AS workspace_name, u.name AS inviter_name, u.email AS inviter_email
       FROM invitations i
       JOIN workspaces w ON w.id = i.workspace_id
       LEFT JOIN users u ON u.id = i.invited_by
       WHERE i.token_hash = ?`,
    )
    .bind(await hashToken(token))
    .first<{
      email: string
      role: Role
      status: string
      expires_at: number
      workspace_name: string
      inviter_name: string | null
      inviter_email: string | null
    }>()
  if (!row) return fail(c, 'not_found', 'That invitation does not exist.', 404)
  if (row.status !== 'pending') return fail(c, 'invitation_used', 'That invitation has already been used.', 409)
  if (row.expires_at <= now()) return fail(c, 'invitation_expired', 'That invitation has expired. Ask for a new one.', 409)
  return privateJson(c, {
    workspaceName: row.workspace_name,
    role: row.role,
    email: row.email,
    inviterName: row.inviter_name ?? row.inviter_email ?? 'A teammate',
    expiresAt: row.expires_at,
  })
})

/** Mounted inside the authenticated API (`/api/invitations`). */
export const invitations = new Hono<AppContext>()

/**
 * `POST /api/invitations` — owner/admin creates a single-use invitation.
 * Returns the raw token once; it is never stored or shown again.
 */
invitations.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_members')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = json.body as { email?: unknown; role?: unknown }
  const email = typeof body.email === 'string' ? normalizeEmail(body.email) : ''
  const role = (typeof body.role === 'string' ? body.role : 'member') as Role
  const fields: Record<string, string> = {}
  if (!isInviteEmail(email)) fields.email = 'Enter a valid email address.'
  if (!INVITABLE_ROLES.includes(role)) fields.role = 'Choose admin, member or viewer.'
  if (Object.keys(fields).length) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, fields)

  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  const existing = await db
    .prepare(
      `SELECT 1 AS ok FROM memberships m JOIN users u ON u.id = m.user_id
       WHERE m.workspace_id = ? AND lower(u.email) = ? AND m.status = 'active'`,
    )
    .bind(workspaceId, email)
    .first<{ ok: number }>()
  if (existing) return fail(c, 'already_member', 'That person is already a member of this workspace.', 409, { email: 'Already a member.' })

  const created = await createInvitation(db, {
    workspaceId,
    email,
    role,
    invitedBy: c.get('identity').userId,
  })

  return privateJson(
    c,
    {
      invitation: { id: created.invitationId, email: created.email, role: created.role, expiresAt: created.expiresAt },
      // Shown once so the inviter can send the link; only its hash is stored.
      token: created.token,
    },
    201,
  )
})

/** `GET /api/invitations` — pending invitations for this workspace. */
invitations.get('/', async (c) => {
  const denied = forbidUnless(c, 'manage_members')
  if (denied) return denied
  const rows = await c
    .get('db')
    .prepare(
      `SELECT i.id, i.email, i.role, i.expires_at, i.created_at, u.name AS invited_by_name
       FROM invitations i LEFT JOIN users u ON u.id = i.invited_by
       WHERE i.workspace_id = ? AND i.status = 'pending'
       ORDER BY i.created_at DESC`,
    )
    .bind(c.get('workspace').id)
    .all<{ id: string; email: string; role: Role; expires_at: number; created_at: number; invited_by_name: string | null }>()
  return privateJson(c, {
    items: rows.results.map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      expiresAt: row.expires_at,
      invitedByName: row.invited_by_name,
    })),
  })
})

/**
 * Accepting an invitation is authenticated but permission-free on purpose: the
 * invitee may currently be a viewer of another workspace (or none at all), and
 * the role being granted must not depend on the role they arrive with. The
 * token, the expiry and the verified email are the whole authorization check.
 */
export const acceptInvitation = new Hono<AppContext>()

acceptInvitation.use('*', requireDb, requireAuth, rateLimit)

acceptInvitation.post('/:token/accept', async (c) => {
  const db = c.get('db')
  const identity = c.get('identity')
  const token = c.req.param('token')
  if (!token || token.length > 200) return fail(c, 'not_found', 'That invitation does not exist.', 404)

  const invitation = await findByToken(db, token)
  if (!invitation) return fail(c, 'not_found', 'That invitation does not exist.', 404)
  if (invitation.status !== 'pending') return fail(c, 'invitation_used', 'That invitation has already been used.', 409)
  if (invitation.expires_at <= now()) return fail(c, 'invitation_expired', 'That invitation has expired. Ask for a new one.', 409)

  const email = identity.email ? normalizeEmail(identity.email) : ''
  if (!email || email !== normalizeEmail(invitation.email)) {
    return fail(c, 'forbidden', 'This invitation was sent to a different email address.', 403)
  }

  // The seat cap is checked before the token is claimed, so a refused accept
  // leaves the invitation pending for when a seat frees up.
  const used = await memberCount(db, invitation.workspace_id)
  if (used >= FREE_LIMITS.members) {
    return planLimit(c, {
      metric: 'members',
      limit: FREE_LIMITS.members,
      used,
      message: `This workspace has all ${FREE_LIMITS.members} seats on the free plan. An owner or admin can remove a member to make room.`,
    })
  }

  const t = now()
  // Claim first: the status transition is the single-use guard, so two parallel
  // accepts cannot both create a membership from one token.
  const claim = await db
    .prepare(`UPDATE invitations SET status = 'accepted', accepted_by = ?, accepted_at = ? WHERE id = ? AND status = 'pending'`)
    .bind(identity.userId, t, invitation.id)
    .run()
  if (!claim.meta.changes) return fail(c, 'invitation_used', 'That invitation has already been used.', 409)

  await db
    .prepare(
      `INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES (?, ?, ?, 'active', ?, ?)
       ON CONFLICT(workspace_id, user_id) DO UPDATE SET status = 'active', updated_at = excluded.updated_at`,
    )
    .bind(invitation.workspace_id, identity.userId, invitation.role, t, t)
    .run()

  const workspace = await db
    .prepare(`SELECT id, name, timezone FROM workspaces WHERE id = ?`)
    .bind(invitation.workspace_id)
    .first<{ id: string; name: string; timezone: string }>()

  return privateJson(c, {
    workspace: { id: workspace?.id ?? invitation.workspace_id, name: workspace?.name ?? '', role: invitation.role },
  })
})
