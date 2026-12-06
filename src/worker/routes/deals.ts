import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, hasForeignLink, invalidAssignee } from '../assignment'
import { forbidRecord } from '../permissions'
import { bulkAssign } from './assign'
import { checkCustomData, customFieldDefinitions, mergeCustomData } from '../custom-fields'
import { ACTIVITY_SELECT, id, mapActivity, mapDeal, mapFile, now } from '../db'
import type { AppContext } from '../env'
import { DEAL_STAGES } from '../../shared/types'
import { readPaging } from '../../shared/pagination'
import { parseDeal } from '../../shared/schemas'
import { defaultPipelineId, resolvePipelineStage, stagesFor } from '../pipelines'
import { CLOSED_STAGES, stopEnrollments } from '../sequences'
import { bumpR2Ops } from '../limits'

export const deals = new Hono<AppContext>()

/** The pipeline a read works on: the one asked for, if this workspace owns it. */
async function pipelineFor(db: D1Database, workspaceId: string, requested: string | null): Promise<string> {
  if (requested) {
    const row = await db.prepare(`SELECT id FROM pipelines WHERE workspace_id = ? AND id = ?`).bind(workspaceId, requested).first<{ id: string }>()
    if (row) return row.id
  }
  return defaultPipelineId(db, workspaceId)
}

const DEAL_FIELDS = `
  d.*, co.name AS company_name,
  CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
  ct.hue AS contact_hue
`

const DEAL_JOINS = `
  FROM deals d
  LEFT JOIN companies co ON co.id = d.company_id AND co.workspace_id = d.workspace_id
  LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.workspace_id = d.workspace_id
`

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const value = Number(raw ?? fallback)
  if (!Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function parseCursor(cursor: string | null): { position: number; id: string } | null {
  if (!cursor) return null
  const [rawPosition, ...rest] = cursor.split('|')
  const position = Number(rawPosition)
  const id = rest.join('|')
  if (!Number.isFinite(position) || !id) return null
  return { position, id }
}

const POSITION_STEP = 1024
/** Below roughly 1/1000 the midpoint of two neighbours stops being a usable key. */
const MIN_GAP = 1e-3

type NeighbourRow = { id: string; stage: string; position: number }

const NEIGHBOUR_SELECT = `SELECT id, stage, position FROM deals WHERE workspace_id = ? AND id = ?`

/** Renumbers one stage to 1024, 2048, … so midpoints stay usable after heavy reordering. */
async function rebalanceStage(db: D1Database, workspaceId: string, pipelineId: string, stage: string): Promise<void> {
  const rows = await db
    .prepare(`SELECT id FROM deals WHERE workspace_id = ? AND pipeline_id = ? AND stage = ? ORDER BY position ASC, id ASC`)
    .bind(workspaceId, pipelineId, stage)
    .all<{ id: string }>()
  const list = rows.results
  for (let i = 0; i < list.length; i += 50) {
    await db.batch(
      list
        .slice(i, i + 50)
        .map((row, j) =>
          db.prepare(`UPDATE deals SET position = ? WHERE workspace_id = ? AND id = ?`).bind((i + j + 1) * POSITION_STEP, workspaceId, row.id),
        ),
    )
  }
}

type NeighbourCheck = 'ok' | 'invalid_neighbour' | 'neighbour_moved'

/** Both neighbours must exist, belong to the target stage, and not be the card itself. */
async function validateNeighbours(
  db: D1Database,
  workspaceId: string,
  stage: string,
  afterId: string | null,
  beforeId: string | null,
  movingId: string,
): Promise<NeighbourCheck> {
  const load = async (dealId: string | null) =>
    dealId ? ((await db.prepare(NEIGHBOUR_SELECT).bind(workspaceId, dealId).first<NeighbourRow>()) ?? null) : null
  const above = await load(afterId)
  const below = await load(beforeId)
  if ((afterId && !above) || (beforeId && !below)) return 'invalid_neighbour'
  if ((afterId === movingId) || (beforeId === movingId)) return 'invalid_neighbour'
  if ((above && above.stage !== stage) || (below && below.stage !== stage)) return 'neighbour_moved'
  return 'ok'
}

/**
 * Rebalances the stage when adjacent positions are closer than MIN_GAP, so a long
 * run of inserts between the same two cards never collapses the ordering key.
 */
async function rebalanceIfTight(db: D1Database, workspaceId: string, pipelineId: string, stage: string): Promise<void> {
  const rows = await db
    .prepare(`SELECT position FROM deals WHERE workspace_id = ? AND pipeline_id = ? AND stage = ? ORDER BY position ASC, id ASC LIMIT 500`)
    .bind(workspaceId, pipelineId, stage)
    .all<{ position: number }>()
  const list = rows.results.map((r) => Number(r.position))
  for (let i = 1; i < list.length; i++) {
    if (list[i] - list[i - 1] < MIN_GAP) {
      await rebalanceStage(db, workspaceId, pipelineId, stage)
      return
    }
  }
}

/**
 * The position expression used by a move. It is evaluated inside the UPDATE, so the
 * read of the neighbours and the write of the new position happen in one statement
 * and concurrent moves cannot both pick the same midpoint.
 *
 *   both neighbours  → (above + below) / 2
 *   only above       → above + 2048 / 2  = above + 1024
 *   only below       → below - 1024
 *   neither          → 1024
 */
const MOVE_POSITION_SQL = `COALESCE((
  SELECT (COALESCE(ap.position, bp.position - 2048) + COALESCE(bp.position, ap.position + 2048)) / 2.0
  FROM (SELECT 1 AS one) AS seed
  LEFT JOIN deals AS ap ON ap.workspace_id = ? AND ap.id = ?
  LEFT JOIN deals AS bp ON bp.workspace_id = ? AND bp.id = ?
), 1024)`

// GET /deals
//   ?perStage=60              board: first N cards per stage + hasMore per stage
//   ?stage=lead&cursor=…      one column: next slice (cursor = "<position>|<id>")
//   ?view=list&page=0         flat list, paginated by updated_at
deals.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = new URL(c.req.url).searchParams
  const pipelineId = await pipelineFor(db, workspaceId, params.get('pipelineId'))
  const stages = await stagesFor(db, pipelineId)
  const stage = params.get('stage')
  const view = params.get('view')
  // assignee=mine|unassigned|<userId>, applied the same way to board, column and list.
  const filter = assigneeFilter(params.get('assignee') ?? null, c.get('identity').userId, 'd.assignee_id')
  // `rotting=1` narrows the board and the list to deals the daily job flagged.
  const filterSql = `${filter ? ` AND ${filter.sql}` : ''}${params.get('rotting') === '1' ? ' AND d.rot_flagged_at IS NOT NULL' : ''}`
  const filterBinds: unknown[] = filter?.bind ? [filter.bind] : []

  if (stage) {
    if (!stages.some((s) => s.key === stage)) return fail(c, 'validation_error', 'Unknown stage.', 400, { stage: 'Unknown stage.' })
    const limit = clampInt(params.get('limit'), 50, 1, 200)
    const cursor = parseCursor(params.get('cursor'))
    const where = cursor
      ? `d.workspace_id = ? AND d.pipeline_id = ? AND d.stage = ? AND (d.position, d.id) > (?, ?)${filterSql}`
      : `d.workspace_id = ? AND d.pipeline_id = ? AND d.stage = ?${filterSql}`
    const binds: unknown[] = cursor
      ? [workspaceId, pipelineId, stage, cursor.position, cursor.id]
      : [workspaceId, pipelineId, stage]
    binds.push(...filterBinds)
    // One extra row tells us whether another slice exists without a COUNT.
    const rows = await db
      .prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE ${where} ORDER BY d.position ASC, d.id ASC LIMIT ?`)
      .bind(...binds, limit + 1)
      .all()
    const results = rows.results as Record<string, unknown>[]
    const items = results.slice(0, limit)
    const last = items[items.length - 1]
    const nextCursor = results.length > limit && last ? `${last.position}|${last.id}` : null
    return privateJson(c, { items: items.map(mapDeal), nextCursor, pipelineId, stages })
  }

  if (view === 'list') {
    const paging = readPaging(params, 50)
    const [rows, count] = await db.batch([
      db
        .prepare(
          `SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.pipeline_id = ?${filterSql} ORDER BY d.updated_at DESC, d.id ASC LIMIT ? OFFSET ?`,
        )
        .bind(workspaceId, pipelineId, ...filterBinds, paging.pageSize, paging.offset),
      db
        .prepare(`SELECT COUNT(*) AS n FROM deals d WHERE d.workspace_id = ? AND d.pipeline_id = ?${filterSql}`)
        .bind(workspaceId, pipelineId, ...filterBinds),
    ])
    const total = Number((count.results[0] as { n: number }).n)
    return privateJson(c, {
      items: (rows.results as Record<string, unknown>[]).map(mapDeal),
      total,
      page: paging.page,
      pageSize: paging.pageSize,
      hasMore: paging.offset + rows.results.length < total,
      pipelineId,
      stages,
    })
  }

  const perStage = clampInt(params.get('perStage'), 60, 1, 200)
  const [rows, counts] = await db.batch([
    db
      .prepare(
        `SELECT * FROM (
           SELECT ${DEAL_FIELDS},
             ROW_NUMBER() OVER (PARTITION BY d.stage ORDER BY d.position ASC, d.id ASC) AS rn
           ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.pipeline_id = ?${filterSql}
         ) WHERE rn <= ? ORDER BY stage, position ASC, id ASC`,
      )
      .bind(workspaceId, pipelineId, ...filterBinds, perStage),
    db
      .prepare(`SELECT d.stage, COUNT(*) AS n FROM deals d WHERE d.workspace_id = ? AND d.pipeline_id = ?${filterSql} GROUP BY d.stage`)
      .bind(workspaceId, pipelineId, ...filterBinds),
  ])
  const hasMore: Record<string, boolean> = {}
  for (const stage of stages) hasMore[stage.key] = false
  for (const row of counts.results as { stage: string; n: number }[]) {
    hasMore[row.stage] = Number(row.n) > perStage
  }
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapDeal),
    hasMore,
    perStage,
    pipelineId,
    stages,
  })
})

// Bulk assign for the board and the list: at most 200 deals, one workspace.
deals.post('/assign', (c) => bulkAssign(c, 'deals'))

deals.get('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const dealId = c.req.param('id')
  const [row, activities, files, activityCount] = await db.batch([
    db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.id = ?`).bind(workspaceId, dealId),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ? AND a.deal_id = ? ORDER BY a.created_at DESC LIMIT 50`).bind(workspaceId, dealId),
    db.prepare(`SELECT * FROM files WHERE workspace_id = ? AND deal_id = ? ORDER BY created_at DESC`).bind(workspaceId, dealId),
    db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE workspace_id = ? AND deal_id = ?`).bind(workspaceId, dealId),
  ])
  const deal = row.results[0]
  if (!deal) return fail(c, 'not_found', 'Not found.', 404)
  const mapped = mapDeal(deal as Record<string, unknown>)
  return privateJson(c, {
    deal: mapped,
    activities: (activities.results as Record<string, unknown>[]).map(mapActivity),
    activityTotal: Number((activityCount.results[0] as { n: number }).n),
    files: (files.results as Record<string, unknown>[]).map(mapFile),
    customFields: await customFieldDefinitions(db, workspaceId, 'deal'),
    stages: await stagesFor(db, mapped.pipelineId),
  })
})

deals.post('/', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseDeal(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const title = input.title ?? ''
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  const resolved = await resolvePipelineStage(db, workspaceId, input.pipelineId, input.stage)
  if (!resolved.ok) {
    return fail(c, 'validation_error', resolved.reason === 'pipeline_not_found' ? 'That pipeline does not exist.' : 'That stage is not in the pipeline.', 400, {
      stage: 'Unknown stage for this pipeline.',
    })
  }
  const stage = resolved.stage
  const pipelineId = resolved.pipelineId
  const stageMap = new Map((await stagesFor(db, pipelineId)).map((s) => [s.key, s.label]))
  const stageLabel = (key: string) => stageMap.get(key) ?? DEAL_STAGES.find((s) => s.key === key)?.label ?? key
  const custom = await checkCustomData(db, workspaceId, 'deal', input.customData ?? {})
  if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)
  if (await hasForeignLink(db, workspaceId, [
    { table: 'companies', id: input.companyId },
    { table: 'contacts', id: input.contactId },
  ])) {
    return fail(c, 'cross_workspace_link', 'That company or contact belongs to another workspace.', 400)
  }

  const result = await idempotent(c, 'deals.create', async () => {
    const dealId = id()
    const t = now()
    const top = await db
      .prepare(`SELECT MIN(position) AS p FROM deals WHERE workspace_id = ? AND pipeline_id = ? AND stage = ?`)
      .bind(workspaceId, pipelineId, stage)
      .first<{ p: number | null }>()
    await db.batch([
      db
        .prepare(
          `INSERT INTO deals (id, workspace_id, pipeline_id, title, company_id, contact_id, assignee_id, value, stage, position, close_date, next_step, next_step_at, custom_data, created_by, updated_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          dealId,
          workspaceId,
          pipelineId,
          title,
          input.companyId ?? null,
          input.contactId ?? null,
          input.assigneeId ?? null,
          input.value ?? 0,
          stage,
          (top?.p ?? 1) - 1,
          input.closeDate ?? null,
          input.nextStep ?? null,
          input.nextStepAt ?? null,
          JSON.stringify(custom.value),
          userId,
          userId,
          t,
          t,
        ),
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
           VALUES (?, ?, 'created', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id(), workspaceId, `Deal created in ${stageLabel(stage)}`, input.contactId ?? null, dealId, input.companyId ?? null, userId, t),
    ])
    const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.id = ?`).bind(workspaceId, dealId).first()
    return { status: 201, body: { deal: mapDeal(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

async function currentDeal(db: D1Database, workspaceId: string, dealId: string) {
  const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.id = ?`).bind(workspaceId, dealId).first()
  return row ? mapDeal(row as Record<string, unknown>) : null
}

deals.patch('/:id', async (c) => {
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const dealId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseDeal(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM deals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, dealId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (await hasForeignLink(db, workspaceId, [
    { table: 'companies', id: input.companyId },
    { table: 'contacts', id: input.contactId },
  ])) {
    return fail(c, 'cross_workspace_link', 'That company or contact belongs to another workspace.', 400)
  }

  // Optimistic concurrency: a move carries the version the client last saw.
  if (input.version !== undefined && Number(input.version) !== Number(existing.version ?? 0)) {
    return privateJson(
      c,
      {
        error: 'stale_write',
        message: 'This deal changed since the board loaded. Nothing was written; the board has been refreshed.',
        deal: await currentDeal(db, workspaceId, dealId),
      },
      409,
    )
  }

  const title = input.title ?? (existing.title as string)
  if (!title) return fail(c, 'validation_error', 'Title is required.', 400, { title: 'Required.' })
  const resolved = await resolvePipelineStage(
    db,
    workspaceId,
    input.pipelineId ?? (existing.pipeline_id as string | null) ?? undefined,
    input.stage ?? (existing.stage as string),
  )
  if (!resolved.ok) {
    return fail(c, 'validation_error', resolved.reason === 'pipeline_not_found' ? 'That pipeline does not exist.' : 'That stage is not in the pipeline.', 400, {
      stage: 'Unknown stage for this pipeline.',
    })
  }
  const stage = resolved.stage
  const pipelineId = resolved.pipelineId
  const stageMap = new Map((await stagesFor(db, pipelineId)).map((s) => [s.key, s.label]))
  const stageLabel = (key: string) => stageMap.get(key) ?? DEAL_STAGES.find((s) => s.key === key)?.label ?? key
  let customJson = JSON.stringify(existing.custom_data ?? '{}')
  if (input.customData !== undefined) {
    const custom = await checkCustomData(db, workspaceId, 'deal', input.customData)
    if (!custom.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, custom.fields)
    customJson = JSON.stringify(mergeCustomData(existing.custom_data, custom.value))
  }
  const position = Number(existing.position)
  const afterId = input.afterId ?? null
  const beforeId = input.beforeId ?? null

  // Move mode: the client names the neighbours, the server owns the number.
  const isMove = input.afterId !== undefined || input.beforeId !== undefined
  if (isMove) {
    const check = await validateNeighbours(db, workspaceId, stage, afterId, beforeId, dealId)
    if (check !== 'ok') {
      return privateJson(
        c,
        {
          error: check,
          message:
            check === 'neighbour_moved'
              ? 'A neighbouring card moved. Nothing was written; the board has been refreshed.'
              : 'That card is no longer where it was. Nothing was written; the board has been refreshed.',
          deal: await currentDeal(db, workspaceId, dealId),
        },
        409,
      )
    }
  }

  const t = now()
  // A move computes its position inside the UPDATE, so neighbours are read and the
  // new value is written atomically; a plain edit keeps the stored position.
  // The version guard lives in the WHERE clause too: the check above can lose a race
  // with a concurrent writer, this one cannot.
  const updateSql = isMove
    ? `UPDATE deals SET title = ?, company_id = ?, contact_id = ?, assignee_id = ?, value = ?, stage = ?, pipeline_id = ?, custom_data = ?, position = ${MOVE_POSITION_SQL}, next_step = ?, next_step_at = ?, rot_flagged_at = NULL, close_date = ?, updated_by = ?, updated_at = ?, version = version + 1
       WHERE workspace_id = ? AND id = ? AND version = ?`
    : `UPDATE deals SET title = ?, company_id = ?, contact_id = ?, assignee_id = ?, value = ?, stage = ?, pipeline_id = ?, custom_data = ?, position = ?, next_step = ?, next_step_at = ?, rot_flagged_at = NULL, close_date = ?, updated_by = ?, updated_at = ?, version = version + 1
       WHERE workspace_id = ? AND id = ? AND version = ?`
  const statements = [
    db
      .prepare(updateSql)
      .bind(
        title,
        input.companyId === undefined ? (existing.company_id as string | null) : input.companyId || null,
        input.contactId === undefined ? (existing.contact_id as string | null) : input.contactId || null,
        input.assigneeId === undefined ? (existing.assignee_id as string | null) : input.assigneeId,
        input.value === undefined ? Number(existing.value) : input.value,
        stage,
        pipelineId,
        customJson,
        ...(isMove ? [workspaceId, afterId, workspaceId, beforeId] : [position]),
        input.nextStep === undefined ? (existing.next_step as string | null) : input.nextStep,
        input.nextStepAt === undefined ? (existing.next_step_at as number | null) : input.nextStepAt,
        input.closeDate === undefined ? (existing.close_date as string | null) : input.closeDate || null,
        userId,
        t,
        workspaceId,
        dealId,
        Number(existing.version ?? 0),
      ),
  ]
  if (stage !== existing.stage) {
    statements.push(
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
           VALUES (?, ?, 'stage', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id(),
          workspaceId,
          `Moved from ${stageLabel(existing.stage as string)} to ${stageLabel(stage)}`,
          (existing.contact_id as string | null) ?? null,
          dealId,
          (existing.company_id as string | null) ?? null,
          userId,
          t,
        ),
    )
  }
  const [written] = await db.batch(statements)
  if (!written.meta.changes) {
    return privateJson(
      c,
      {
        error: 'stale_write',
        message: 'This deal changed since the board loaded. Nothing was written; the board has been refreshed.',
        deal: await currentDeal(db, workspaceId, dealId),
      },
      409,
    )
  }
  // Closing a deal ends every cadence attached to it.
  if (CLOSED_STAGES.includes(stage) && !CLOSED_STAGES.includes(existing.stage as string)) {
    await stopEnrollments(db, workspaceId, { dealId }, 'The deal closed')
  }
  if (isMove) await rebalanceIfTight(db, workspaceId, pipelineId, stage)
  const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.workspace_id = ? AND d.id = ?`).bind(workspaceId, dealId).first()
  return privateJson(c, { deal: mapDeal(row as Record<string, unknown>) })
})

deals.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const dealId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM deals WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, dealId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  const keys = await db.prepare(`SELECT key FROM files WHERE workspace_id = ? AND deal_id = ?`).bind(workspaceId, dealId).all<{ key: string }>()
  await db.batch([
    db.prepare(`DELETE FROM files WHERE workspace_id = ? AND deal_id = ?`).bind(workspaceId, dealId),
    db.prepare(`DELETE FROM activities WHERE workspace_id = ? AND deal_id = ?`).bind(workspaceId, dealId),
    db.prepare(`UPDATE tasks SET deal_id = NULL WHERE workspace_id = ? AND deal_id = ?`).bind(workspaceId, dealId),
    db.prepare(`DELETE FROM deals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, dealId),
  ])
  if (c.env.FILES && keys.results.length) {
    await c.env.FILES.delete(keys.results.map((r) => r.key))
    // Every deleted object is a Class A operation on the deployment's allowance.
    await bumpR2Ops(db, workspaceId, 'r2_writes', keys.results.length)
  }
  return privateJson(c, { ok: true })
})
