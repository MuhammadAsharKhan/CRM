import { Hono, type MiddlewareHandler } from 'hono'

import { now, requireDb } from '../db'
import type { AppContext } from '../env'
import { fail } from '../http'
import { clearWorkspace, seedWorkspace } from '../seed'
import type { WorkspaceRef } from '../tenancy'
import { companies } from './companies'
import { contacts } from './contacts'
import { deals } from './deals'
import { forecast, goals } from './forecast'
import { members } from './members'
import { tasks } from './tasks'
import { workspace } from './workspace'

/**
 * The public demo workspace.
 *
 * `/api/demo/*` answers without an ID token, so a visitor can look around before
 * signing up. It is a real workspace row (`demo_mode = 1`) read through the same
 * routers the app uses — the data is real D1 data, not fixtures in the client —
 * and every write is refused before it reaches a handler. The nightly cron
 * clears and re-seeds it, so visitors cannot leave anything behind.
 */
export const DEMO_WORKSPACE_ID = 'ws-demo'
export const DEMO_USER_ID = 'demo-user'
const DEMO_WORKSPACE_NAME = 'Acme Co (demo)'
const DEMO_USER_EMAIL = 'demo@example.com'

/**
 * Creates the demo workspace on first use and seeds it once. Two visitors can
 * arrive at the same time, so seeding is claimed with a conditional UPDATE: only
 * the request that flips `seeded_at` from NULL writes rows.
 */
async function ensureDemoWorkspace(db: D1Database): Promise<WorkspaceRef> {
  const t = now()
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO users (id, email, name, picture, status, created_at, updated_at)
         VALUES (?, ?, 'Demo visitor', NULL, 'active', ?, ?)`,
      )
      .bind(DEMO_USER_ID, DEMO_USER_EMAIL, t, t),
    db
      .prepare(
        `INSERT OR IGNORE INTO workspaces (id, name, demo_mode, record_visibility, timezone, seeded_at, onboarded_at, created_at, legacy_owner)
         VALUES (?, ?, 1, 'all', 'UTC', NULL, ?, ?, NULL)`,
      )
      .bind(DEMO_WORKSPACE_ID, DEMO_WORKSPACE_NAME, t, t),
    db
      .prepare(
        `INSERT OR IGNORE INTO memberships (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES (?, ?, 'owner', 'active', ?, ?)`,
      )
      .bind(DEMO_WORKSPACE_ID, DEMO_USER_ID, t, t),
  ])

  const row = await db
    .prepare(`SELECT id, name, seeded_at, timezone FROM workspaces WHERE id = ?`)
    .bind(DEMO_WORKSPACE_ID)
    .first<{ id: string; name: string; seeded_at: number | null; timezone: string }>()

  let seededAt = row?.seeded_at ?? null
  if (seededAt === null) {
    const claim = await db
      .prepare(`UPDATE workspaces SET seeded_at = ? WHERE id = ? AND seeded_at IS NULL`)
      .bind(t, DEMO_WORKSPACE_ID)
      .run()
    if (claim.meta.changes) {
      try {
        await seedWorkspace(db, DEMO_USER_ID, DEMO_WORKSPACE_ID)
      } catch (error) {
        await db.prepare(`UPDATE workspaces SET seeded_at = NULL WHERE id = ?`).bind(DEMO_WORKSPACE_ID).run()
        throw error
      }
      seededAt = t
    } else {
      const after = await db
        .prepare(`SELECT seeded_at FROM workspaces WHERE id = ?`)
        .bind(DEMO_WORKSPACE_ID)
        .first<{ seeded_at: number | null }>()
      seededAt = after?.seeded_at ?? null
    }
  }

  return {
    id: DEMO_WORKSPACE_ID,
    name: row?.name ?? DEMO_WORKSPACE_NAME,
    // A visitor is a viewer: even without the write guard, the matrix refuses.
    role: 'viewer',
    seededAt,
    timezone: row?.timezone ?? 'UTC',
    rotDays: 14,
    onboardedAt: t,
    demoMode: true,
    status: 'active',
  }
}

/**
 * Nightly reset: empty the demo workspace and seed it again from scratch.
 * Returns false when no demo workspace exists yet, so the caller can say so
 * instead of reporting a reset that never happened.
 */
export async function resetDemoWorkspace(env: { DB?: D1Database }): Promise<boolean> {
  if (!env.DB) return false
  const db = env.DB
  // A demo workspace that was never visited has nothing to reset.
  const exists = await db.prepare(`SELECT 1 AS ok FROM workspaces WHERE id = ?`).bind(DEMO_WORKSPACE_ID).first<{ ok: number }>()
  if (!exists) return false
  await clearWorkspace(db, DEMO_WORKSPACE_ID)
  await seedWorkspace(db, DEMO_USER_ID, DEMO_WORKSPACE_ID)
  return true
}

/**
 * Fills the request context with the demo workspace. There is no token here on
 * purpose; nothing in this router can read a caller-supplied workspace id.
 */
const demoSession: MiddlewareHandler<AppContext> = async (c, next) => {
  const workspaceRef = await ensureDemoWorkspace(c.get('db'))
  c.set('identity', { userId: DEMO_USER_ID, email: null, name: 'Demo visitor', picture: null })
  c.set('user', { sub: DEMO_USER_ID, name: 'Demo visitor', email: '' })
  c.set('workspace', workspaceRef)
  await next()
}

/** Refuses every mutation: the demo is a read-only preview of real data. */
const readOnly: MiddlewareHandler<AppContext> = async (c, next) => {
  const { method } = c.req
  if (method !== 'GET' && method !== 'HEAD') {
    // Read the body out before refusing, so the connection stays reusable.
    await c.req.raw.text().catch(() => undefined)
    return fail(c, 'read_only_demo', 'The demo is read-only. Create a free account to make changes.', 403)
  }
  await next()
}

export const demo = new Hono<AppContext>()

demo.use('*', requireDb, demoSession, readOnly)

// Same routers as the authenticated API, so the demo and the app cannot drift.
demo.route('/', workspace)
demo.route('/contacts', contacts)
demo.route('/companies', companies)
demo.route('/deals', deals)
demo.route('/tasks', tasks)
demo.route('/members', members)
// Read-only forecast and goals: the dashboard widgets work in the demo too.
demo.route('/forecast', forecast)
demo.route('/goals', goals)
