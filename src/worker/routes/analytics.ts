// Aggregates for the showcase charts. Three read-only endpoints, each one
// GROUP BY over a tenant table, filtered by `workspace_id` from the session and
// by `deleted_at IS NULL` so the trash never appears in a chart.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { fail } from '../http'
import { ensureDefaultPipeline, stagesFor } from '../pipelines'

const DAY_MS = 86_400_000
const MAX_DAYS = 400

export const analytics = new Hono<AppContext>()

/**
 * Activity heatmap: one row per day that has activity, for the last `days`.
 * The client fills the grid; missing dates are simply zero.
 */
analytics.get('/activity', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = new URL(c.req.url).searchParams
  const rawDays = Number(params.get('days') ?? 371)
  const days = Number.isFinite(rawDays) ? Math.min(MAX_DAYS, Math.max(1, Math.floor(rawDays))) : 371

  const where: string[] = []
  const binds: unknown[] = [workspaceId, Date.now() - days * DAY_MS]
  const scope = [
    ['contactId', 'contact_id'],
    ['dealId', 'deal_id'],
    ['companyId', 'company_id'],
  ] as const
  for (const [param, column] of scope) {
    const value = params.get(param)
    if (value) {
      where.push(` AND ${column} = ?`)
      binds.push(value)
    }
  }

  const rows = await db
    .prepare(
      `SELECT date(created_at / 1000, 'unixepoch') AS day, COUNT(*) AS n
       FROM activities
       WHERE workspace_id = ? AND deleted_at IS NULL AND created_at >= ?${where.join('')}
       GROUP BY day ORDER BY day`,
    )
    .bind(...binds)
    .all<{ day: string; n: number }>()

  const counts = rows.results.map((row) => ({ date: row.day, count: Number(row.n) }))
  const total = counts.reduce((sum, row) => sum + row.count, 0)
  const max = counts.reduce((best, row) => Math.max(best, row.count), 0)
  return privateJson(c, { days: counts, total, max, windowDays: days })
})

/**
 * Cohorts: contacts grouped by the month they were created, crossed with the
 * week (0–11) in which they next had any activity. One GROUP BY produces the
 * whole grid; the route turns it into percentages.
 */
analytics.get('/cohorts', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const weeks = 8

  const [retention, sizes] = await db.batch([
    db
      .prepare(
        `SELECT strftime('%Y-%m', c.created_at / 1000, 'unixepoch') AS cohort,
                MIN(CAST((a.created_at - c.created_at) / ${7 * DAY_MS} AS INTEGER), ${weeks - 1}) AS week,
                COUNT(DISTINCT c.id) AS n
         FROM contacts c
         JOIN activities a ON a.contact_id = c.id AND a.workspace_id = c.workspace_id AND a.deleted_at IS NULL
         WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND a.created_at >= c.created_at
         GROUP BY cohort, week
         ORDER BY cohort`,
      )
      .bind(workspaceId),
    db
      .prepare(
        `SELECT strftime('%Y-%m', created_at / 1000, 'unixepoch') AS cohort, COUNT(*) AS n
         FROM contacts WHERE workspace_id = ? AND deleted_at IS NULL
         GROUP BY cohort ORDER BY cohort DESC LIMIT 6`,
      )
      .bind(workspaceId),
  ])

  const weekHits = new Map<string, Map<number, number>>()
  for (const row of retention.results as { cohort: string; week: number; n: number }[]) {
    const bucket = weekHits.get(row.cohort) ?? new Map<number, number>()
    bucket.set(Number(row.week), Number(row.n))
    weekHits.set(row.cohort, bucket)
  }

  const items = (sizes.results as { cohort: string; n: number }[]).map((row) => {
    const size = Number(row.n)
    const hits = weekHits.get(row.cohort) ?? new Map<number, number>()
    return {
      cohort: row.cohort,
      size,
      weeks: Array.from({ length: weeks }, (_, week) => {
        const active = hits.get(week) ?? 0
        return { week, active, percent: size ? Math.round((active / size) * 100) : 0 }
      }),
    }
  })
  return privateJson(c, { weeks, items })
})

/** Funnel: deals per stage, count and value, in the pipeline's own order. */
analytics.get('/funnel', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = new URL(c.req.url).searchParams
  const requested = params.get('pipelineId')
  const pipelineId = requested || (await ensureDefaultPipeline(db, workspaceId))
  const stages = await stagesFor(db, pipelineId)
  if (!stages.length) return fail(c, 'not_found', 'Not found.', 404)

  const rows = await db
    .prepare(
      `SELECT stage, COUNT(*) AS n, COALESCE(SUM(value), 0) AS v
       FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND pipeline_id = ?
       GROUP BY stage`,
    )
    .bind(workspaceId, pipelineId)
    .all<{ stage: string; n: number; v: number }>()
  const counts = new Map(rows.results.map((row) => [row.stage, { count: Number(row.n), value: Number(row.v) }]))
  const items = stages.map((stage) => ({
    key: stage.key,
    label: stage.label,
    count: counts.get(stage.key)?.count ?? 0,
    value: counts.get(stage.key)?.value ?? 0,
  }))
  return privateJson(c, {
    pipelineId,
    items,
    total: items.reduce((sum, row) => sum + row.count, 0),
    totalValue: items.reduce((sum, row) => sum + row.value, 0),
  })
})
