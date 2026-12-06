// Forecast maths shared by GET /api/forecast, the goal actuals and the overview.
// A deal belongs to a period when its close date falls inside it; an open deal
// with no close date is "expected sometime" and counts in every period window.

import type { Forecast, ForecastBucket, ForecastPeriod } from '../shared/types'
import { monthKeyInZone } from './time'

export interface PeriodWindow {
  /** Inclusive, YYYY-MM-DD. */
  start: string
  /** Exclusive, YYYY-MM-DD. */
  end: string
}

/** The month or quarter containing `at`, in the workspace's calendar. */
export function periodWindow(period: ForecastPeriod, timezone: string, at = Date.now()): PeriodWindow {
  const [year, month] = monthKeyInZone(at, timezone).split('-').map(Number)
  const firstMonth = period === 'quarter' ? Math.floor((month - 1) / 3) * 3 + 1 : month
  const months = period === 'quarter' ? 3 : 1
  const endMonths = firstMonth - 1 + months
  const endYear = year + Math.floor(endMonths / 12)
  const endMonth = (endMonths % 12) + 1
  return {
    start: `${year}-${String(firstMonth).padStart(2, '0')}-01`,
    end: `${endYear}-${String(endMonth).padStart(2, '0')}-01`,
  }
}

interface DealRow {
  id: string
  value: number
  stage: string
  pipeline_id: string
  assignee_id: string | null
  close_date: string | null
}

const emptyBucket = (id: string, name: string): ForecastBucket => ({
  id,
  name,
  weighted: 0,
  bestCase: 0,
  committed: 0,
  openCount: 0,
  wonCount: 0,
})

/**
 * Weighted value = value × stage probability, read from the pipeline the deal
 * actually sits in. Unknown stages fall back to the default pipeline's key, so a
 * renamed stage never silently becomes worth 100%.
 */
export async function forecastFor(
  db: D1Database,
  workspaceId: string,
  period: ForecastPeriod,
  timezone: string,
  at = Date.now(),
): Promise<Forecast> {
  const window = periodWindow(period, timezone, at)
  const [pipelines, stages, deals, members] = await db.batch([
    db.prepare(`SELECT id, name FROM pipelines WHERE workspace_id = ? ORDER BY name ASC`).bind(workspaceId),
    db
      .prepare(
        `SELECT s.pipeline_id, s.key, s.probability, p.is_default
         FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id AND p.workspace_id = ?
         ORDER BY p.is_default DESC, s.position ASC`,
      )
      .bind(workspaceId),
    db
      .prepare(`SELECT id, value, stage, pipeline_id, assignee_id, close_date FROM deals WHERE workspace_id = ?`)
      .bind(workspaceId),
    db
      .prepare(
        `SELECT m.user_id, COALESCE(NULLIF(u.name, ''), NULLIF(u.email, ''), 'A teammate') AS name
         FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`,
      )
      .bind(workspaceId),
  ])

  const probability = new Map<string, number>()
  const fallback = new Map<string, number>()
  for (const row of stages.results as { pipeline_id: string; key: string; probability: number; is_default: number }[]) {
    const value = Math.max(0, Math.min(100, Number(row.probability) || 0))
    probability.set(`${row.pipeline_id}\u0000${row.key}`, value)
    if (Number(row.is_default) === 1 && !fallback.has(row.key)) fallback.set(row.key, value)
  }

  const byPipeline = new Map<string, ForecastBucket>()
  for (const row of pipelines.results as { id: string; name: string }[]) byPipeline.set(row.id, emptyBucket(row.id, row.name))

  const owners = new Map<string, string>([['', 'Unassigned']])
  for (const row of members.results as { user_id: string; name: string }[]) owners.set(row.user_id, row.name)
  const byOwner = new Map<string, ForecastBucket>()
  for (const [id, name] of owners) byOwner.set(id, emptyBucket(id, name))

  const totals = emptyBucket('total', 'Total')

  const inWindow = (closeDate: string | null) => closeDate !== null && closeDate >= window.start && closeDate < window.end

  for (const deal of deals.results as DealRow[]) {
    const open = deal.stage !== 'won' && deal.stage !== 'lost'
    const expected = open && (deal.close_date === null || inWindow(deal.close_date))
    const won = deal.stage === 'won' && inWindow(deal.close_date)
    if (!expected && !won) continue

    const value = Number(deal.value) || 0
    const ownerId = deal.assignee_id ?? ''
    const pipelineBucket = byPipeline.get(deal.pipeline_id) ?? emptyBucket(deal.pipeline_id, 'Pipeline')
    const ownerBucket = byOwner.get(ownerId) ?? emptyBucket(ownerId, 'A teammate')
    byPipeline.set(pipelineBucket.id, pipelineBucket)
    byOwner.set(ownerBucket.id, ownerBucket)

    for (const bucket of [totals, pipelineBucket, ownerBucket]) {
      if (won) {
        bucket.committed += value
        bucket.wonCount += 1
      } else {
        const percent = probability.get(`${deal.pipeline_id}\u0000${deal.stage}`) ?? fallback.get(deal.stage) ?? 0
        bucket.weighted += (value * percent) / 100
        bucket.bestCase += value
        bucket.openCount += 1
      }
    }
  }

  const round = (value: number) => Math.round(value)
  const finish = (bucket: ForecastBucket): ForecastBucket => ({
    ...bucket,
    weighted: round(bucket.weighted),
    bestCase: round(bucket.bestCase),
    committed: round(bucket.committed),
  })

  return {
    period,
    start: window.start,
    end: window.end,
    weighted: round(totals.weighted),
    bestCase: round(totals.bestCase),
    committed: round(totals.committed),
    openCount: totals.openCount,
    wonCount: totals.wonCount,
    byPipeline: [...byPipeline.values()].map(finish).filter((bucket) => bucket.openCount + bucket.wonCount > 0),
    byOwner: [...byOwner.values()].map(finish).filter((bucket) => bucket.openCount + bucket.wonCount > 0),
  }
}

/**
 * What the goals measure: revenue is the value of deals won in the window and
 * `deals_won` is how many there were, per owner when a goal names one.
 */
export async function goalActuals(
  db: D1Database,
  workspaceId: string,
  period: ForecastPeriod,
  timezone: string,
  at = Date.now(),
): Promise<Map<string, { revenue: number; dealsWon: number }>> {
  const window = periodWindow(period, timezone, at)
  const rows = await db
    .prepare(
      `SELECT value, assignee_id FROM deals
       WHERE workspace_id = ? AND stage = 'won' AND close_date >= ? AND close_date < ?`,
    )
    .bind(workspaceId, window.start, window.end)
    .all<{ value: number; assignee_id: string | null }>()

  const actuals = new Map<string, { revenue: number; dealsWon: number }>()
  for (const row of rows.results) {
    const key = row.assignee_id ?? ''
    const entry = actuals.get(key) ?? { revenue: 0, dealsWon: 0 }
    entry.revenue += Number(row.value) || 0
    entry.dealsWon += 1
    actuals.set(key, entry)
  }
  return actuals
}
