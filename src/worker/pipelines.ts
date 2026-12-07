import type { PipelineStage } from '../shared/types'

/**
 * Pipelines own their stages; a deal points at a pipeline and stores the stage
 * key, so `stage` stays the column every query already filters on.
 *
 * The default pipeline is created on demand with a deterministic id, which keeps
 * provisioning idempotent and matches what migration 0010 wrote for existing
 * workspaces.
 */
export const DEFAULT_PIPELINE_NAME = 'Sales pipeline'

export const DEFAULT_STAGES: Omit<PipelineStage, 'id'>[] = [
  { key: 'lead', label: 'Lead', probability: 10, position: 0, color: '#94a3b8' },
  { key: 'qualified', label: 'Qualified', probability: 30, position: 1, color: '#60a5fa' },
  { key: 'proposal', label: 'Proposal', probability: 55, position: 2, color: '#a78bfa' },
  { key: 'negotiation', label: 'Negotiation', probability: 75, position: 3, color: '#fbbf24' },
  { key: 'won', label: 'Won', probability: 100, position: 4, color: '#34d399' },
  { key: 'lost', label: 'Lost', probability: 0, position: 5, color: '#f87171' },
]

export const defaultPipelineIdFor = (workspaceId: string) => `pipe-${workspaceId}`

interface StageRow {
  id: string
  pipeline_id: string
  key: string
  label: string
  probability: number
  position: number
  color: string | null
}

export const mapStage = (row: StageRow): PipelineStage => ({
  id: row.id,
  key: row.key,
  label: row.label,
  probability: Number(row.probability),
  position: Number(row.position),
  color: row.color ?? null,
})

/** Creates the default pipeline and its stages if the workspace has none yet. */
export async function ensureDefaultPipeline(db: D1Database, workspaceId: string): Promise<string> {
  const pipelineId = defaultPipelineIdFor(workspaceId)
  const t = Date.now()
  await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO pipelines (id, workspace_id, name, is_default, position, created_at, updated_at)
         VALUES (?, ?, ?, 1, 0, ?, ?)`,
      )
      .bind(pipelineId, workspaceId, DEFAULT_PIPELINE_NAME, t, t),
    ...DEFAULT_STAGES.map((stage) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO pipeline_stages (id, workspace_id, pipeline_id, key, label, probability, position, color)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(`ps-${workspaceId}-${stage.key}`, workspaceId, pipelineId, stage.key, stage.label, stage.probability, stage.position, stage.color ?? null),
    ),
  ])
  return pipelineId
}

/** The workspace's default pipeline, creating it (and its stages) if missing. */
export async function defaultPipelineId(db: D1Database, workspaceId: string): Promise<string> {
  const row = await db
    .prepare(`SELECT id FROM pipelines WHERE workspace_id = ? ORDER BY is_default DESC, position ASC, created_at ASC LIMIT 1`)
    .bind(workspaceId)
    .first<{ id: string }>()
  if (row) {
    const stages = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM pipeline_stages ps JOIN pipelines p ON p.id = ps.pipeline_id AND p.workspace_id = ps.workspace_id WHERE ps.pipeline_id = ?`,
      )
      .bind(row.id)
      .first<{ n: number }>()
    if (Number(stages?.n ?? 0) > 0) return row.id
  }
  return ensureDefaultPipeline(db, workspaceId)
}

export async function stagesFor(db: D1Database, pipelineId: string): Promise<PipelineStage[]> {
  const rows = await db
    .prepare(
      `SELECT ps.id, ps.pipeline_id, ps.key, ps.label, ps.probability, ps.position, ps.color
       FROM pipeline_stages ps JOIN pipelines p ON p.id = ps.pipeline_id AND p.workspace_id = ps.workspace_id
       WHERE ps.pipeline_id = ? ORDER BY ps.position ASC`,
    )
    .bind(pipelineId)
    .all<StageRow>()
  return rows.results.map(mapStage)
}

/**
 * Resolves the pipeline a deal write belongs to, and checks the stage key
 * against that pipeline. A client can name a pipeline; it can never name one
 * from another workspace, because the lookup is workspace-scoped.
 */
export async function resolvePipelineStage(
  db: D1Database,
  workspaceId: string,
  requestedPipeline: string | undefined,
  stage: string | undefined,
): Promise<{ ok: true; pipelineId: string; stage: string } | { ok: false; reason: 'pipeline_not_found' | 'stage_not_found' }> {
  let pipelineId: string | null = null
  if (requestedPipeline) {
    const row = await db
      .prepare(`SELECT id FROM pipelines WHERE workspace_id = ? AND id = ?`)
      .bind(workspaceId, requestedPipeline)
      .first<{ id: string }>()
    if (!row) return { ok: false, reason: 'pipeline_not_found' }
    pipelineId = row.id
  } else {
    pipelineId = await defaultPipelineId(db, workspaceId)
  }

  const stages = await stagesFor(db, pipelineId)
  const resolvedStage = stage ?? stages[0]?.key ?? 'lead'
  if (!stages.some((s) => s.key === resolvedStage)) return { ok: false, reason: 'stage_not_found' }
  return { ok: true, pipelineId, stage: resolvedStage }
}
