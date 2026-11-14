import type { MiddlewareHandler } from 'hono'

import type { AppContext } from './env'
import { fail } from './http'
import { now } from './db'
import type { Identity } from './identity'
import { seedWorkspace } from './seed'
import type { Role } from '../shared/types'

/** The workspace a request runs in, resolved server-side. Never from a header. */
export interface WorkspaceRef {
  id: string
  name: string
  role: Role
  seededAt: number | null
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
  return `${first || 'Your'}'s workspace`
}

/** Keeps the `users` row in step with the provider without touching roles. */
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
         updated_at = excluded.updated_at`,
    )
    .bind(identity.userId, identity.email, identity.name, identity.picture, t, t)
    .run()
}

export async function isDeactivated(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare(`SELECT status FROM users WHERE id = ?`).bind(userId).first<{ status: string }>()
  return row?.status === 'deactivated'
}

/**
 * Gives a person a workspace of their own on first use: user row, workspace,
 * owner membership and the legacy `workspaces` row (the current build still
 * reads it), then sample data — all written with `workspace_id` so no seeded
 * row can be left unowned.
 */
export async function provisionWorkspace(db: D1Database, identity: Identity): Promise<WorkspaceRef> {
  await upsertUser(db, identity)
  const workspaceId = workspaceIdFor(identity.userId)
  const name = personalName(identity)
  const t = now()

  const existing = await db
    .prepare(`SELECT id, name, seeded_at FROM workspace_records WHERE id = ? OR legacy_owner_sub = ?`)
    .bind(workspaceId, identity.userId)
    .first<{ id: string; name: string; seeded_at: number | null }>()

  if (existing) {
    // The workspace predates this request (upgrade or an earlier visit): make
    // sure the membership and the legacy row exist, but never reseed.
    await db.batch([
      db
        .prepare(
          `INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
           VALUES (?, ?, 'owner', 'active', ?, ?)`,
        )
        .bind(existing.id, identity.userId, t, t),
      db.prepare(`INSERT OR IGNORE INTO workspaces (owner_sub, name, created_at) VALUES (?, ?, ?)`).bind(identity.userId, existing.name, t),
    ])
    return { id: existing.id, name: existing.name, role: 'owner', seededAt: existing.seeded_at }
  }

  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO workspace_records (id, name, demo_mode, record_visibility, seeded_at, created_at, legacy_owner_sub)
         VALUES (?, ?, 0, 'all', NULL, ?, ?)`,
      )
      .bind(workspaceId, name, t, identity.userId),
    db.prepare(`INSERT OR IGNORE INTO workspaces (owner_sub, name, created_at) VALUES (?, ?, ?)`).bind(identity.userId, name, t),
    db
      .prepare(
        `INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, 'owner', 'active', ?, ?)`,
      )
      .bind(workspaceId, identity.userId, t, t),
  ])

  // A concurrent first request may have seeded already; only seed once.
  const fresh = await db.prepare(`SELECT seeded_at FROM workspace_records WHERE id = ?`).bind(workspaceId).first<{ seeded_at: number | null }>()
  let seededAt = fresh?.seeded_at ?? null
  if (seededAt === null) {
    await seedWorkspace(db, identity.userId, workspaceId)
    seededAt = now()
  }
  return { id: workspaceId, name, role: 'owner', seededAt }
}

/**
 * Active workspace for a request: the single active membership, or a personal
 * workspace provisioned on first use. Client-supplied ids are never consulted.
 */
export async function resolveWorkspace(db: D1Database, identity: Identity): Promise<WorkspaceRef> {
  if (await isDeactivated(db, identity.userId)) throw new AccessRevokedError()
  const row = await db
    .prepare(
      `SELECT w.id, w.name, w.seeded_at, m.role
       FROM memberships m JOIN workspace_records w ON w.id = m.workspace_id
       WHERE m.user_id = ? AND m.status = 'active'
       ORDER BY m.created_at DESC LIMIT 1`,
    )
    .bind(identity.userId)
    .first<{ id: string; name: string; seeded_at: number | null; role: Role }>()
  if (row) return { id: row.id, name: row.name, role: row.role, seededAt: row.seeded_at }
  return provisionWorkspace(db, identity)
}

/**
 * Resolves the workspace once per request and exposes `{ id, role }`. Every
 * query below this middleware binds `c.get('workspace').id`; a deactivated user
 * fails here with 403, which is what makes deactivation immediate.
 */
export const requireWorkspace: MiddlewareHandler<AppContext> = async (c, next) => {
  try {
    c.set('workspace', await resolveWorkspace(c.get('db'), c.get('identity')))
  } catch (error) {
    if (error instanceof AccessRevokedError) return fail(c, 'access_revoked', error.message, 403)
    throw error
  }
  await next()
}

/** Renames the workspace in the new table and in the legacy one the build still reads. */
export async function renameWorkspace(db: D1Database, workspace: WorkspaceRef, legacyOwner: string, name: string): Promise<void> {
  await db.batch([
    db.prepare(`UPDATE workspace_records SET name = ? WHERE id = ?`).bind(name, workspace.id),
    db.prepare(`UPDATE workspaces SET name = ? WHERE owner_sub = ?`).bind(name, legacyOwner),
  ])
}
