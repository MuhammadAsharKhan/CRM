import { now } from './db'
import type { Identity } from './identity'
import { seedWorkspace } from './seed'
import { runtimeTimeZone } from './time'
import type { Role } from '../shared/types'

/** Lifecycle status set by the platform control plane (migration 0016). */
export type WorkspaceStatus = 'active' | 'suspended' | 'archived'

/** The workspace a request runs in, resolved server-side. Never from a header. */
export interface WorkspaceRef {
  id: string
  name: string
  role: Role
  seededAt: number | null
  /** IANA zone the workspace's calendar uses for month boundaries. */
  timezone: string
  /** Days without activity before a deal is flagged as rotting. */
  rotDays: number
  /** Null until the person finished onboarding; drives the /onboarding redirect. */
  onboardedAt: number | null
  /** True for the public demo workspace, which refuses every write. */
  demoMode: boolean
  /** A suspended workspace keeps its data but refuses every request. */
  status: WorkspaceStatus
}

export class AccessRevokedError extends Error {
  constructor() {
    super('This account no longer has access to the workspace.')
    this.name = 'AccessRevokedError'
  }
}

/**
 * Deterministic id for a personal workspace. It is the same rule migration
 * 0006 used (`ws-` + hex of the legacy owner), so the upgraded database and a
 * brand-new install agree on the id and provisioning stays idempotent.
 */
export function workspaceIdFor(userId: string): string {
  let hex = ''
  for (const byte of new TextEncoder().encode(userId)) hex += byte.toString(16).padStart(2, '0')
  return `ws-${hex}`
}

function personalName(identity: Identity): string {
  const first = identity.name?.trim().split(/\s+/)[0]
  if (first) return `${first}'s workspace`
  const local = identity.email?.split('@')[0]?.trim()
  return local ? `${local}'s workspace` : 'Your workspace'
}

/**
 * Keeps the `users` row in step with the verified token, so a profile rename in
 * Firebase shows up in members, assignment and attribution without a second
 * sign-in. Never touches status or roles.
 *
 * The update only fires when a field actually differs: an authenticated request
 * that carries the same profile must not cost a row write (a polling tab would
 * otherwise write the `users` table on every request).
 */
export async function upsertUser(db: D1Database, identity: Identity): Promise<void> {
  const t = now()
  await db
    .prepare(
      `INSERT INTO users (id, email, name, picture, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         email = COALESCE(excluded.email, users.email),
         name = COALESCE(excluded.name, users.name),
         picture = COALESCE(excluded.picture, users.picture),
         updated_at = excluded.updated_at
       WHERE COALESCE(excluded.email, users.email) IS NOT users.email
          OR COALESCE(excluded.name, users.name) IS NOT users.name
          OR COALESCE(excluded.picture, users.picture) IS NOT users.picture`,
    )
    .bind(identity.userId, identity.email, identity.name, identity.picture, t, t)
    .run()
}

export async function isDeactivated(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT status FROM users WHERE id = ?`).bind(userId).first<{ status: string }>()
  return row?.status === 'deactivated'
}

/**
 * Gives a person a workspace of their own on first use: workspace row, owner
 * membership and sample data, all written with `workspace_id` so no seeded row
 * can be left unowned. The timezone comes from the runtime so month boundaries
 * match the calendar the first user actually sees.
 */
export async function provisionWorkspace(db: D1Database, identity: Identity): Promise<WorkspaceRef> {
  await upsertUser(db, identity)
  const workspaceId = workspaceIdFor(identity.userId)
  const name = personalName(identity)
  const timezone = runtimeTimeZone()
  const t = now()

  const existing = await db
    .prepare(`SELECT id, name, seeded_at, timezone, rot_days, onboarded_at, demo_mode, status FROM workspaces WHERE id = ? OR legacy_owner = ?`)
    .bind(workspaceId, identity.userId)
    .first<{
      id: string
      name: string
      seeded_at: number | null
      timezone: string
      rot_days: number
      onboarded_at: number | null
      demo_mode: number
      status: string
    }>()

  if (existing) {
    // The workspace predates this request (upgrade or an earlier visit): make
    // sure the owner membership exists, but never reseed.
    await db
      .prepare(
        `INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, 'owner', 'active', ?, ?)`,
      )
      .bind(existing.id, identity.userId, t, t)
      .run()
    return {
      id: existing.id,
      name: existing.name,
      role: 'owner',
      seededAt: existing.seeded_at,
      timezone: existing.timezone,
      rotDays: Number(existing.rot_days ?? 14),
      onboardedAt: existing.onboarded_at,
      demoMode: Number(existing.demo_mode) === 1,
      status: (existing.status as WorkspaceStatus) ?? 'active',
    }
  }

  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO workspaces (id, name, demo_mode, record_visibility, timezone, seeded_at, onboarded_at, created_at, legacy_owner)
         VALUES (?, ?, 0, 'all', ?, NULL, NULL, ?, ?)`,
      )
      .bind(workspaceId, name, timezone, t, identity.userId),
    db
      .prepare(
        `INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, 'owner', 'active', ?, ?)`,
      )
      .bind(workspaceId, identity.userId, t, t),
  ])

  // A concurrent first request may have seeded already; only seed once.
  const fresh = await db.prepare(`SELECT seeded_at FROM workspaces WHERE id = ?`).bind(workspaceId).first<{ seeded_at: number | null }>()
  let seededAt = fresh?.seeded_at ?? null
  if (seededAt === null) {
    await seedWorkspace(db, identity.userId, workspaceId)
    seededAt = now()
  }
  return { id: workspaceId, name, role: 'owner', seededAt, timezone, rotDays: 14, onboardedAt: null, demoMode: false, status: 'active' }
}

/**
 * Active workspace for a request: the most recent active membership, or a
 * personal workspace provisioned on first use. Client-supplied ids are never
 * consulted. The users row is refreshed first so every authenticated request
 * carries the current profile.
 */
export async function resolveWorkspace(db: D1Database, identity: Identity): Promise<WorkspaceRef> {
  await upsertUser(db, identity)
  if (await isDeactivated(db, identity.userId)) throw new AccessRevokedError()
  const row = await db
    .prepare(
      `SELECT w.id, w.name, w.seeded_at, w.timezone, w.rot_days, w.onboarded_at, w.demo_mode, w.status, m.role
       FROM memberships m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = ? AND m.status = 'active'
       ORDER BY m.updated_at DESC, m.created_at DESC, m.workspace_id DESC LIMIT 1`,
    )
    .bind(identity.userId)
    .first<{
      id: string
      name: string
      seeded_at: number | null
      timezone: string
      rot_days: number
      onboarded_at: number | null
      demo_mode: number
      status: string
      role: Role
    }>()
  if (row) {
    return {
      id: row.id,
      name: row.name,
      role: row.role,
      seededAt: row.seeded_at,
      timezone: row.timezone,
      rotDays: Number(row.rot_days ?? 14),
      onboardedAt: row.onboarded_at,
      demoMode: Number(row.demo_mode) === 1,
      status: (row.status as WorkspaceStatus) ?? 'active',
    }
  }

  // Someone whose only membership was revoked still has membership rows, just
  // none active. Provisioning a fresh workspace here would turn a revocation
  // into a silent redirect, so the request is refused instead. A teammate who
  // was removed from someone else's workspace while owning their own resolves
  // that personal workspace above, which is the intended outcome.
  const revoked = await db.prepare(`SELECT 1 AS ok FROM memberships WHERE user_id = ? LIMIT 1`).bind(identity.userId).first<{ ok: number }>()
  if (revoked) throw new AccessRevokedError()

  return provisionWorkspace(db, identity)
}

/** Marks onboarding done. Existing timestamps are never overwritten. */
export async function markOnboarded(db: D1Database, workspaceId: string): Promise<number> {
  const t = now()
  await db
    .prepare(`UPDATE workspaces SET onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?`)
    .bind(t, workspaceId)
    .run()
  return t
}

/** Renames the workspace. Only the resolved workspace is ever touched. */
export async function renameWorkspace(db: D1Database, workspace: WorkspaceRef, name: string, timezone?: string): Promise<void> {
  if (timezone) {
    await db.prepare(`UPDATE workspaces SET name = ?, timezone = ? WHERE id = ?`).bind(name, timezone, workspace.id).run()
    return
  }
  await db.prepare(`UPDATE workspaces SET name = ? WHERE id = ?`).bind(name, workspace.id).run()
}
