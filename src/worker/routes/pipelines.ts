import { Hono } from 'hono'

import { privateJson } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import { DEFAULT_STAGES, ensureDefaultPipeline, stagesFor } from '../pipelines'
import { parsePipeline, parsePipelineStages } from '../../shared/schemas'
import type { Pipeline } from '../../shared/types'

/**
 * Pipelines and their stages. Reading is open to members (the board needs the
 * columns); creating, renaming and re-staging is an owner/admin setting.
 */
export const pipelines = new Hono<AppContext>()

interface PipelineRow {
  id: string
  name: string
  is_default: number
  position: number
}

async function forecastFor(db: D1Database, workspaceId: string, pipelineId: string) {
  const [open, weighted] = await db.batch([
    db
      .prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(value), 0) AS v FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND pipeline_id = ? AND stage NOT IN ('won', 'lost')`)
      .bind(workspaceId, pipelineId),
    db
      .prepare(
        `SELECT COALESCE(SUM(d.value * s.probability / 100.0), 0) AS w
         FROM deals d JOIN pipeline_stages s ON s.pipeline_id = d.pipeline_id AND s.key = d.stage
         WHERE d.workspace_id = ? AND d.pipeline_id = ? AND d.stage NOT IN ('won', 'lost')`,
      )
      .bind(workspaceId, pipelineId),
  ])
  const row = open.results[0] as { n: number; v: number }
  return {
    openCount: Number(row.n),
    openValue: Number(row.v),
    weightedValue: Math.round(Number((weighted.results[0] as { w: number }).w)),
  }
}

async function loadPipelines(db: D1Database, workspaceId: string): Promise<(Pipeline & { forecast: Awaited<ReturnType<typeof forecastFor>> })[]> {
  await ensureDefaultPipeline(db, workspaceId)
  const rows = await db
    .prepare(`SELECT id, name, is_default, position FROM pipelines WHERE workspace_id = ? ORDER BY is_default DESC, position ASC, created_at ASC`)
    .bind(workspaceId)
    .all<PipelineRow>()
  const items = []
  for (const row of rows.results) {
    items.push({
      id: row.id,
      name: row.name,
      isDefault: Number(row.is_default) === 1,
      position: Number(row.position),
      stages: await stagesFor(db, row.id),
      forecast: await forecastFor(db, workspaceId, row.id),
    })
  }
  return items
}

pipelines.get('/', async (c) => privateJson(c, { items: await loadPipelines(c.get('db'), c.get('workspace').id) }))

pipelines.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parsePipeline(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  await ensureDefaultPipeline(db, workspaceId)

  const stages = json.body && typeof json.body === 'object' && 'stages' in (json.body as object)
    ? parsePipelineStages(json.body)
    : ({ ok: true, value: DEFAULT_STAGES.map((stage) => ({ ...stage, color: stage.color ?? null })) } as const)
  if (!stages.ok) return fail(c, 'validation_error', 'Check the pipeline stages.', 400, stages.fields)

  const position = await db
    .prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM pipelines WHERE workspace_id = ?`)
    .bind(workspaceId)
    .first<{ p: number }>()
  const pipelineId = id()
  const t = now()
  await db.batch([
    db
      .prepare(`INSERT INTO pipelines (id, workspace_id, name, is_default, position, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?)`)
      .bind(pipelineId, workspaceId, input.name, Number(position?.p ?? 0), t, t),
    ...stages.value.map((stage, index) =>
      db
        .prepare(
          `INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, key, label, probability, position, color)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id(), workspaceId, pipelineId, stage.key, stage.label, stage.probability, index, stage.color),
    ),
  ])

  const items = await loadPipelines(db, workspaceId)
  return privateJson(c, { pipeline: items.find((p) => p.id === pipelineId) ?? null }, 201)
})

pipelines.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const pipelineId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parsePipeline(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value

  const existing = await db
    .prepare(`SELECT id, name, is_default FROM pipelines WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, pipelineId)
    .first<{ id: string; name: string; is_default: number }>()
  if (!existing) return fail(c, 'not_found', 'That pipeline does not exist.', 404)

  if (input.isDefault === true) {
    // Exactly one default per workspace: the board opens on it.
    await db.batch([
      db.prepare(`UPDATE pipelines SET is_default = 0 WHERE workspace_id = ?`).bind(workspaceId),
      db.prepare(`UPDATE pipelines SET is_default = 1, updated_at = ? WHERE workspace_id = ? AND id = ?`).bind(now(), workspaceId, pipelineId),
    ])
  }
  if (input.name !== undefined) {
    await db.prepare(`UPDATE pipelines SET name = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`).bind(input.name, now(), workspaceId, pipelineId)
  }

  const items = await loadPipelines(db, workspaceId)
  return privateJson(c, { pipeline: items.find((p) => p.id === pipelineId) ?? null })
})

pipelines.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const pipelineId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT id, is_default FROM pipelines WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, pipelineId)
    .first<{ id: string; is_default: number }>()
  if (!existing) return fail(c, 'not_found', 'That pipeline does not exist.', 404)
  if (Number(existing.is_default) === 1) return fail(c, 'pipeline_default', 'The default pipeline cannot be deleted.', 409)

  const deals = await db.prepare(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND pipeline_id = ?`).bind(workspaceId, pipelineId).first<{ n: number }>()
  if (Number(deals?.n ?? 0) > 0) {
    return fail(c, 'pipeline_in_use', 'Move or delete the deals in this pipeline first.', 409)
  }

  await db.batch([
    db.prepare(`DELETE FROM pipeline_stages WHERE workspace_id = ? AND pipeline_id = ?`).bind(workspaceId, pipelineId),
    db.prepare(`DELETE FROM pipelines WHERE workspace_id = ? AND id = ?`).bind(workspaceId, pipelineId),
  ])
  return privateJson(c, { ok: true })
})

/** Replaces a pipeline's stages. Keys already used by deals must survive. */
pipelines.put('/:id/stages', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const pipelineId = c.req.param('id')
  const existing = await db
    .prepare(`SELECT id FROM pipelines WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, pipelineId)
    .first<{ id: string }>()
  if (!existing) return fail(c, 'not_found', 'That pipeline does not exist.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parsePipelineStages(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the pipeline stages.', 400, parsed.fields)

  const current = await stagesFor(db, pipelineId)
  const used = await db
    .prepare(`SELECT DISTINCT stage FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND pipeline_id = ?`)
    .bind(workspaceId, pipelineId)
    .all<{ stage: string }>()
  const nextKeys = new Set(parsed.value.map((stage) => stage.key))
  const removed = used.results.map((row) => row.stage).filter((key) => !nextKeys.has(key))
  if (removed.length) {
    return fail(c, 'stage_in_use', `Deals still sit in ${removed.join(', ')}. Move them before removing those stages.`, 409, {
      stages: `Still in use: ${removed.join(', ')}`,
    })
  }

  // Keep the row id of a key that survives, so anything referencing a stage id
  // (colour, probability history) keeps pointing at the same stage.
  const byKey = new Map(current.map((stage) => [stage.key, stage]))
  await db.batch([
    db.prepare(`DELETE FROM pipeline_stages WHERE workspace_id = ? AND pipeline_id = ?`).bind(workspaceId, pipelineId),
    ...parsed.value.map((stage) =>
      db
        .prepare(
          `INSERT INTO pipeline_stages (id, workspace_id, pipeline_id, key, label, probability, position, color)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(byKey.get(stage.key)?.id ?? id(), workspaceId, pipelineId, stage.key, stage.label, stage.probability, stage.position, stage.color),
    ),
    db.prepare(`UPDATE pipelines SET updated_at = ? WHERE workspace_id = ? AND id = ?`).bind(now(), workspaceId, pipelineId),
  ])

  const items = await loadPipelines(db, workspaceId)
  return privateJson(c, { pipeline: items.find((p) => p.id === pipelineId) ?? null })
})

