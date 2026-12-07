// First-run tour state, scoped to (workspace, person, tour).
//
// The tour is shown once per person per workspace and never again after it is
// dismissed or finished, so the flag is stored server-side instead of in the
// browser: clearing site data must not bring the tour back.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { fail } from '../http'
import { now } from '../db'

const TOURS = new Set(['onboarding'])

export const tours = new Hono<AppContext>()

tours.get('/:tour', async (c) => {
  const tour = c.req.param('tour')
  if (!TOURS.has(tour)) return fail(c, 'not_found', 'Not found.', 404)
  const row = await c
    .get('db')
    .prepare(`SELECT dismissed_at FROM user_tours WHERE workspace_id = ? AND user_id = ? AND tour = ?`)
    .bind(c.get('workspace').id, c.get('identity').userId, tour)
    .first<{ dismissed_at: number }>()
  return privateJson(c, { tour, dismissed: Boolean(row), dismissedAt: row ? Number(row.dismissed_at) : null })
})

tours.post('/:tour/dismiss', async (c) => {
  const tour = c.req.param('tour')
  if (!TOURS.has(tour)) return fail(c, 'not_found', 'Not found.', 404)
  const db = c.get('db')
  // The first dismissal is the one that counts; a repeat reports the stored
  // timestamp rather than the one it just computed, so the answer is true.
  await db
    .prepare(
      `INSERT INTO user_tours (workspace_id, user_id, tour, dismissed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id, user_id, tour) DO NOTHING`,
    )
    .bind(c.get('workspace').id, c.get('identity').userId, tour, now())
    .run()
  const row = await db
    .prepare(`SELECT dismissed_at FROM user_tours WHERE workspace_id = ? AND user_id = ? AND tour = ?`)
    .bind(c.get('workspace').id, c.get('identity').userId, tour)
    .first<{ dismissed_at: number }>()
  return privateJson(c, { tour, dismissed: true, dismissedAt: Number(row?.dismissed_at ?? now()) })
})
