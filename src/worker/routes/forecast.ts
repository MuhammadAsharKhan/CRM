import { Hono } from 'hono'

import { privateJson } from '../auth'
import { id, mapGoal, now } from '../db'
import type { AppContext } from '../env'
import { forecastFor, goalActuals } from '../forecast'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import type { ForecastPeriod, Goal } from '../../shared/types'
import { parseGoal } from '../../shared/schemas'

function readPeriod(raw: string | null): ForecastPeriod {
  return raw === 'quarter' ? 'quarter' : 'month'
}

/** Goals plus their actuals for one period, workspace-wide or per owner. */
async function goalsFor(db: D1Database, workspaceId: string, period: ForecastPeriod, timezone: string): Promise<Goal[]> {
  const [rows, actuals] = await Promise.all([
    db
      .prepare(
        `SELECT g.*, COALESCE(NULLIF(u.name, ''), NULLIF(u.email, '')) AS user_name
         FROM goals g LEFT JOIN users u ON u.id = g.user_id
         WHERE g.workspace_id = ? AND g.period = ? ORDER BY g.user_id IS NOT NULL, g.metric ASC`,
      )
      .bind(workspaceId, period)
      .all(),
    goalActuals(db, workspaceId, period, timezone),
  ])

  return (rows.results as Record<string, unknown>[]).map((row) => {
    const goal = mapGoal(row)
    const entry = actuals.get(goal.userId ?? '') ?? { revenue: 0, dealsWon: 0 }
    return { ...goal, actual: goal.metric === 'revenue' ? entry.revenue : entry.dealsWon }
  })
}

export const forecast = new Hono<AppContext>()

forecast.get('/', async (c) => {
  const period = readPeriod(new URL(c.req.url).searchParams.get('period'))
  const body = await forecastFor(c.get('db'), c.get('workspace').id, period, c.get('workspace').timezone)
  return privateJson(c, body)
})

export const goals = new Hono<AppContext>()

goals.get('/', async (c) => {
  const period = readPeriod(new URL(c.req.url).searchParams.get('period'))
  return privateJson(c, { items: await goalsFor(c.get('db'), c.get('workspace').id, period, c.get('workspace').timezone) })
})

goals.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseGoal(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value as Required<typeof parsed.value>
  const userId = value.userId ?? null

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  if (userId) {
    const member = await db
      .prepare(`SELECT user_id FROM memberships WHERE workspace_id = ? AND user_id = ? AND status = 'active'`)
      .bind(workspaceId, userId)
      .first<{ user_id: string }>()
    if (!member) return fail(c, 'invalid_assignee', 'That person is not an active member.', 400, { userId: 'Not a member.' })
  }

  // One goal per period, metric and owner: setting it again retargets it.
  const t = now()
  const goalId = id()
  await db
    .prepare(
      `INSERT INTO goals (id, workspace_id, period, metric, target, user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, period, metric, COALESCE(user_id, '')) DO UPDATE SET target = excluded.target, updated_at = excluded.updated_at`,
    )
    .bind(goalId, workspaceId, value.period, value.metric, value.target, userId, t, t)
    .run()

  const list = await goalsFor(db, workspaceId, value.period, c.get('workspace').timezone)
  const saved = list.find((goal) => goal.metric === value.metric && (goal.userId ?? null) === userId)
  return privateJson(c, { goal: saved }, 201)
})

goals.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const existing = await db.prepare(`SELECT id FROM goals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('id')).first<{ id: string }>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseGoal(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const value = parsed.value
  if (value.userId) {
    const member = await db
      .prepare(`SELECT user_id FROM memberships WHERE workspace_id = ? AND user_id = ? AND status = 'active'`)
      .bind(workspaceId, value.userId)
      .first<{ user_id: string }>()
    if (!member) return fail(c, 'invalid_assignee', 'That person is not an active member.', 400, { userId: 'Not a member.' })
  }

  await db
    .prepare(
      `UPDATE goals SET target = COALESCE(?, target), user_id = CASE WHEN ? THEN ? ELSE user_id END, updated_at = ?
       WHERE workspace_id = ? AND id = ?`,
    )
    .bind(value.target ?? null, value.userId !== undefined ? 1 : 0, value.userId ?? null, now(), workspaceId, existing.id)
    .run()

  const row = await db.prepare(`SELECT period FROM goals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, existing.id).first<{ period: ForecastPeriod }>()
  const list = await goalsFor(db, workspaceId, row?.period ?? 'month', c.get('workspace').timezone)
  return privateJson(c, { goal: list.find((goal) => goal.id === existing.id) ?? null })
})

goals.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  await c.get('db').prepare(`DELETE FROM goals WHERE workspace_id = ? AND id = ?`).bind(c.get('workspace').id, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})
