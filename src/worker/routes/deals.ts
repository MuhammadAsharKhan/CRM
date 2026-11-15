import { Hono } from 'hono'

import { fail, idempotent, readJson } from '../http'
import { privateJson } from '../auth'
import { assigneeFilter, hasForeignLink, invalidAssignee } from '../assignment'
import { forbidRecord, forbidUnless } from '../permissions'
import { ACTIVITY_SELECT, id, mapActivity, mapDeal, mapFile, now } from '../db'
import type { AppContext } from '../env'
import { DEAL_STAGES } from '../../shared/types'
import { readPaging } from '../../shared/pagination'
import { parseDeal } from '../../shared/schemas'

export const deals = new Hono<AppContext>()

const stageLabel = (stage: string) => DEAL_STAGES.find((s) => s.key === stage)?.label ?? stage
const isStage = (stage: unknown): stage is string => DEAL_STAGES.some((s) => s.key === stage)

const DEAL_FIELDS = `
  d.*, co.name AS company_name,
  CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
  ct.hue AS contact_hue
`

const DEAL_JOINS = `
  FROM deals d
  LEFT JOIN companies co ON co.id = d.company_id AND co.owner_sub = d.owner_sub
  LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.owner_sub = d.owner_sub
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

const NEIGHBOUR_SELECT = `SELECT id, stage, position FROM deals WHERE owner_sub = ? AND id = ?`

/** Renumbers one stage to 1024, 2048, … so midpoints stay usable after heavy reordering. */
async function rebalanceStage(db: D1Database, owner: string, stage: string): Promise<void> {
  const rows = await db
    .prepare(`SELECT id FROM deals WHERE owner_sub = ? AND stage = ? ORDER BY position ASC, id ASC`)
    .bind(owner, stage)
    .all<{ id: string }>()
  const list = rows.results
  for (let i = 0; i < list.length; i += 50) {
    await db.batch(
      list
        .slice(i, i + 50)
        .map((row, j) =>
          db.prepare(`UPDATE deals SET position = ? WHERE owner_sub = ? AND id = ?`).bind((i + j + 1) * POSITION_STEP, owner, row.id),
        ),
    )
  }
}

type NeighbourCheck = 'ok' | 'invalid_neighbour' | 'neighbour_moved'

/** Both neighbours must exist, belong to the target stage, and not be the card itself. */
async function validateNeighbours(
  db: D1Database,
  owner: string,
  stage: string,
  afterId: string | null,
  beforeId: string | null,
  movingId: string,
): Promise<NeighbourCheck> {
  const load = async (dealId: string | null) =>
    dealId ? ((await db.prepare(NEIGHBOUR_SELECT).bind(owner, dealId).first<NeighbourRow>()) ?? null) : null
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
async function rebalanceIfTight(db: D1Database, owner: string, stage: string): Promise<void> {
  const rows = await db
    .prepare(`SELECT position FROM deals WHERE owner_sub = ? AND stage = ? ORDER BY position ASC, id ASC LIMIT 500`)
    .bind(owner, stage)
    .all<{ position: number }>()
  const list = rows.results.map((r) => Number(r.position))
  for (let i = 1; i < list.length; i++) {
    if (list[i] - list[i - 1] < MIN_GAP) {
      await rebalanceStage(db, owner, stage)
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
  LEFT JOIN deals AS ap ON ap.owner_sub = ? AND ap.id = ?
  LEFT JOIN deals AS bp ON bp.owner_sub = ? AND bp.id = ?
), 1024)`

// GET /deals
//   ?perStage=60              board: first N cards per stage + hasMore per stage
//   ?stage=lead&cursor=…      one column: next slice (cursor = "<position>|<id>")
//   ?view=list&page=0         flat list, paginated by updated_at
deals.get('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const params = new URL(c.req.url).searchParams
  const stage = params.get('stage')
  const view = params.get('view')
  // assignee=mine|unassigned|<userId>, applied the same way to board, column and list.
  const filter = assigneeFilter(params.get('assignee') ?? null, c.get('identity').userId, 'd.assignee_id')
  const filterSql = filter ? ` AND ${filter.sql}` : ''
  const filterBinds: unknown[] = filter?.bind ? [filter.bind] : []

  if (stage) {
    if (!isStage(stage)) return fail(c, 'validation_error', 'Unknown stage.', 400, { stage: 'Unknown stage.' })
    const limit = clampInt(params.get('limit'), 50, 1, 200)
    const cursor = parseCursor(params.get('cursor'))
    const where = cursor
      ? `d.owner_sub = ? AND d.stage = ? AND (d.position, d.id) > (?, ?)${filterSql}`
      : `d.owner_sub = ? AND d.stage = ?${filterSql}`
    const binds: unknown[] = cursor ? [owner, stage, cursor.position, cursor.id] : [owner, stage]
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
    return privateJson(c, { items: items.map(mapDeal), nextCursor })
  }

  if (view === 'list') {
    const paging = readPaging(params, 50)
    const [rows, count] = await db.batch([
      db
        .prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.owner_sub = ?${filterSql} ORDER BY d.updated_at DESC, d.id ASC LIMIT ? OFFSET ?`)
        .bind(owner, ...filterBinds, paging.pageSize, paging.offset),
      db.prepare(`SELECT COUNT(*) AS n FROM deals d WHERE d.owner_sub = ?${filterSql}`).bind(owner, ...filterBinds),
    ])
    const total = Number((count.results[0] as { n: number }).n)
    return privateJson(c, {
      items: (rows.results as Record<string, unknown>[]).map(mapDeal),
      total,
      page: paging.page,
      pageSize: paging.pageSize,
      hasMore: paging.offset + rows.results.length < total,
    })
  }

  const perStage = clampInt(params.get('perStage'), 60, 1, 200)
  const [rows, counts] = await db.batch([
    db
      .prepare(
        `SELECT * FROM (
           SELECT ${DEAL_FIELDS},
             ROW_NUMBER() OVER (PARTITION BY d.stage ORDER BY d.position ASC, d.id ASC) AS rn
           ${DEAL_JOINS} WHERE d.owner_sub = ?${filterSql}
         ) WHERE rn <= ? ORDER BY stage, position ASC, id ASC`,
      )
      .bind(owner, ...filterBinds, perStage),
    db.prepare(`SELECT d.stage, COUNT(*) AS n FROM deals d WHERE d.owner_sub = ?${filterSql} GROUP BY d.stage`).bind(owner, ...filterBinds),
  ])
  const hasMore: Record<string, boolean> = {}
  for (const row of counts.results as { stage: string; n: number }[]) {
    hasMore[row.stage] = Number(row.n) > perStage
  }
  return privateJson(c, {
    items: (rows.results as Record<string, unknown>[]).map(mapDeal),
    hasMore,
    perStage,
  })
})

// Bulk assign for the board and the list: at most 200 deals, one workspace.
deals.post('/assign', async (c) => {
  const denied = forbidUnless(c, 'assign')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = json.body as { ids?: unknown; assigneeId?: unknown }
  const ids = Array.isArray(body.ids) ? body.ids.filter((value): value is string => typeof value === 'string' && value.length <= 64) : []
  if (!ids.length || ids.length > 200) return fail(c, 'validation_error', 'Choose between 1 and 200 records.', 400, { ids: '1–200 ids.' })
  if (body.assigneeId !== null && body.assigneeId !== undefined && typeof body.assigneeId !== 'string') {
    return fail(c, 'validation_error', 'Invalid assignee.', 400, { assigneeId: 'Invalid assignee.' })
  }
  const assigneeId = (body.assigneeId as string | null | undefined) ?? null
  const deniedAssignee = await invalidAssignee(c, assigneeId)
  if (deniedAssignee) return deniedAssignee

  const db = c.get('db')
  const owner = c.get('user').sub
  const workspaceId = c.get('workspace').id
  const placeholders = ids.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT created_by, assignee_id FROM deals WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`)
    .bind(owner, workspaceId, ...ids)
    .all<{ created_by: string | null; assignee_id: string | null }>()
  for (const row of rows.results) {
    const recordDenied = forbidRecord(c, 'update', row)
    if (recordDenied) return recordDenied
  }
  await db
    .prepare(`UPDATE deals SET assignee_id = ?, updated_by = ?, updated_at = ?, version = version + 1 WHERE owner_sub = ? AND workspace_id = ? AND id IN (${placeholders})`)
    .bind(assigneeId, c.get('identity').userId, now(), owner, workspaceId, ...ids)
    .run()
  return privateJson(c, { ok: true, updated: rows.results.length })
})

deals.get('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const dealId = c.req.param('id')
  const [row, activities, files, activityCount] = await db.batch([
    db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.owner_sub = ? AND d.id = ?`).bind(owner, dealId),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.owner_sub = ? AND a.deal_id = ? ORDER BY a.created_at DESC LIMIT 50`).bind(owner, dealId),
    db.prepare(`SELECT * FROM files WHERE owner_sub = ? AND deal_id = ? ORDER BY created_at DESC`).bind(owner, dealId),
    db.prepare(`SELECT COUNT(*) AS n FROM activities WHERE owner_sub = ? AND deal_id = ?`).bind(owner, dealId),
  ])
  const deal = row.results[0]
  if (!deal) return fail(c, 'not_found', 'Not found.', 404)
  return privateJson(c, {
    deal: mapDeal(deal as Record<string, unknown>),
    activities: (activities.results as Record<string, unknown>[]).map(mapActivity),
    activityTotal: Number((activityCount.results[0] as { n: number }).n),
    files: (files.results as Record<string, unknown>[]).map(mapFile),
  })
})

deals.post('/', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseDeal(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const title = input.title ?? ''
  const stage = input.stage ?? 'lead'
  const workspaceId = c.get('workspace').id
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (await hasForeignLink(db, workspaceId, [
    { table: 'companies', id: input.companyId },
    { table: 'contacts', id: input.contactId },
  ])) {
    return fail(c, 'cross_workspace_link', 'That company or contact belongs to another workspace.', 400)
  }

  const result = await idempotent(c, 'deals.create', async () => {
  const dealId = id()
  const t = now()
  const top = await db.prepare(`SELECT MIN(position) AS p FROM deals WHERE owner_sub = ? AND stage = ?`).bind(owner, stage).first<{ p: number | null }>()
  await db.batch([
    db
      .prepare(
        `INSERT INTO deals (id, owner_sub, workspace_id, title, company_id, contact_id, assignee_id, value, stage, position, close_date, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        dealId,
        owner,
        c.get('workspace').id,
        title,
        input.companyId ?? null,
        input.contactId ?? null,
        input.assigneeId ?? null,
        input.value ?? 0,
        stage,
        (top?.p ?? 1) - 1,
        input.closeDate ?? null,
        owner,
        owner,
        t,
        t,
      ),
    db
      .prepare(
        `INSERT INTO activities (id, owner_sub, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
         VALUES (?, ?, ?, 'created', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id(), owner, c.get('workspace').id, `Deal created in ${stageLabel(stage)}`, input.contactId ?? null, dealId, input.companyId ?? null, owner, t),
  ])
  const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.owner_sub = ? AND d.id = ?`).bind(owner, dealId).first()
  return { status: 201, body: { deal: mapDeal(row as Record<string, unknown>) } }
  })
  if (result.replayed) c.header('Idempotency-Replayed', 'true')
  return privateJson(c, result.body, result.status)
})

async function currentDeal(db: D1Database, owner: string, dealId: string) {
  const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.owner_sub = ? AND d.id = ?`).bind(owner, dealId).first()
  return row ? mapDeal(row as Record<string, unknown>) : null
}

deals.patch('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const dealId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseDeal(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const existing = await db.prepare(`SELECT * FROM deals WHERE owner_sub = ? AND id = ?`).bind(owner, dealId).first<Record<string, unknown>>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', existing)
  if (deniedEdit) return deniedEdit
  const deniedAssignee = await invalidAssignee(c, input.assigneeId)
  if (deniedAssignee) return deniedAssignee
  if (await hasForeignLink(db, c.get('workspace').id, [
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
        deal: await currentDeal(db, owner, dealId),
      },
      409,
    )
  }

  const title = input.title ?? (existing.title as string)
  if (!title) return fail(c, 'validation_error', 'Title is required.', 400, { title: 'Required.' })
  const stage = input.stage ?? (existing.stage as string)
  const position = Number(existing.position)
  const afterId = input.afterId ?? null
  const beforeId = input.beforeId ?? null

  // Move mode: the client names the neighbours, the server owns the number.
  const isMove = input.afterId !== undefined || input.beforeId !== undefined
  if (isMove) {
    const check = await validateNeighbours(db, owner, stage, afterId, beforeId, dealId)
    if (check !== 'ok') {
      return privateJson(
        c,
        {
          error: check,
          message:
            check === 'neighbour_moved'
              ? 'A neighbouring card moved. Nothing was written; the board has been refreshed.'
              : 'That card is no longer where it was. Nothing was written; the board has been refreshed.',
          deal: await currentDeal(db, owner, dealId),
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
    ? `UPDATE deals SET title = ?, company_id = ?, contact_id = ?, assignee_id = ?, value = ?, stage = ?, position = ${MOVE_POSITION_SQL}, close_date = ?, updated_by = ?, updated_at = ?, version = version + 1
       WHERE owner_sub = ? AND id = ? AND version = ?`
    : `UPDATE deals SET title = ?, company_id = ?, contact_id = ?, assignee_id = ?, value = ?, stage = ?, position = ?, close_date = ?, updated_by = ?, updated_at = ?, version = version + 1
       WHERE owner_sub = ? AND id = ? AND version = ?`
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
        ...(isMove ? [owner, afterId, owner, beforeId] : [position]),
        input.closeDate === undefined ? (existing.close_date as string | null) : input.closeDate || null,
        c.get('identity').userId,
        t,
        owner,
        dealId,
        Number(existing.version ?? 0),
      ),
  ]
  if (stage !== existing.stage) {
    statements.push(
      db
        .prepare(
          `INSERT INTO activities (id, owner_sub, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
           VALUES (?, ?, ?, 'stage', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          id(),
          owner,
          c.get('workspace').id,
          `Moved from ${stageLabel(existing.stage as string)} to ${stageLabel(stage)}`,
          (existing.contact_id as string | null) ?? null,
          dealId,
          (existing.company_id as string | null) ?? null,
          owner,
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
        deal: await currentDeal(db, owner, dealId),
      },
      409,
    )
  }
  if (isMove) await rebalanceIfTight(db, owner, stage)
  const row = await db.prepare(`SELECT ${DEAL_FIELDS} ${DEAL_JOINS} WHERE d.owner_sub = ? AND d.id = ?`).bind(owner, dealId).first()
  return privateJson(c, { deal: mapDeal(row as Record<string, unknown>) })
})

deals.delete('/:id', async (c) => {
  const db = c.get('db')
  const owner = c.get('user').sub
  const dealId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT created_by, assignee_id FROM deals WHERE owner_sub = ? AND id = ?`)
    .bind(owner, dealId)
    .first<{ created_by: string | null; assignee_id: string | null }>()
  if (existing) {
    const denied = forbidRecord(c, 'delete', existing)
    if (denied) return denied
  }
  const keys = await db.prepare(`SELECT key FROM files WHERE owner_sub = ? AND deal_id = ?`).bind(owner, dealId).all<{ key: string }>()
  await db.batch([
    db.prepare(`DELETE FROM files WHERE owner_sub = ? AND deal_id = ?`).bind(owner, dealId),
    db.prepare(`DELETE FROM activities WHERE owner_sub = ? AND deal_id = ?`).bind(owner, dealId),
    db.prepare(`UPDATE tasks SET deal_id = NULL WHERE owner_sub = ? AND deal_id = ?`).bind(owner, dealId),
    db.prepare(`DELETE FROM deals WHERE owner_sub = ? AND id = ?`).bind(owner, dealId),
  ])
  if (c.env.FILES && keys.results.length) await c.env.FILES.delete(keys.results.map((r) => r.key))
  return privateJson(c, { ok: true })
})
