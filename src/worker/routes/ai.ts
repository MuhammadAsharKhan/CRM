import { Hono } from 'hono'

import { AI_DAILY_CAP, AI_MODEL, buildDraftMessages, consumeAiCall, refundAiCall, runAiDraft, type DraftActivity } from '../ai'
import { privateJson } from '../auth'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { bumpUsage, platformStatus, planLimit, serviceBusy } from '../limits'
import { instanceId, log } from '../observability'
import type { AiDraftType } from '../../shared/types'

const TYPES: readonly AiDraftType[] = ['followup', 'summary', 'next_step']

/**
 * Optional AI drafting. The binding check comes first, so a deployment without
 * Workers AI answers consistently (503) instead of failing on some record.
 */
export const ai = new Hono<AppContext>()

ai.post('/draft', async (c) => {
  if (!c.env.AI) return fail(c, 'ai_unavailable', 'AI drafting is not configured on this deployment.', 503)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = (json.body ?? {}) as Record<string, unknown>
  const type = body.type
  const recordType = body.recordType
  const recordId = typeof body.recordId === 'string' ? body.recordId : ''

  if (!TYPES.includes(type as AiDraftType)) {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { type: 'Choose followup, summary or next_step.' })
  }
  if (recordType !== 'deal' && recordType !== 'company') {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { recordType: 'Choose a deal or a company.' })
  }
  if (!recordId || recordId.length > 64) {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { recordId: 'Choose a record.' })
  }

  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  // The kill switch comes before any work: a deployment near its free allowance
  // pauses AI for the rest of the UTC day, while cheap reads stay up.
  const platform = await platformStatus(db)
  if (platform.degraded) return serviceBusy(c, platform)

  // Only the fields a share page would show: no emails, no custom internals.
  const record =
    recordType === 'deal'
      ? await db
          .prepare(
            `SELECT d.title, d.value, d.stage, d.close_date, d.next_step,
               co.name AS company, ct.first_name || ' ' || ct.last_name AS contact,
               (SELECT label FROM pipeline_stages ps WHERE ps.pipeline_id = d.pipeline_id AND ps.key = d.stage LIMIT 1) AS stage_label
             FROM deals d
             LEFT JOIN companies co ON co.id = d.company_id AND co.workspace_id = d.workspace_id
             LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.workspace_id = d.workspace_id
             WHERE d.workspace_id = ? AND d.deleted_at IS NULL AND d.id = ?`,
          )
          .bind(workspaceId, recordId)
          .first<Record<string, unknown>>()
      : await db
          .prepare(
            `SELECT co.name, co.domain, co.industry, co.size, co.location,
               (SELECT COUNT(*) FROM deals d WHERE d.company_id = co.id AND d.workspace_id = co.workspace_id AND d.deleted_at IS NULL AND d.stage NOT IN ('won', 'lost')) AS open_deals,
               (SELECT COALESCE(SUM(value), 0) FROM deals d WHERE d.company_id = co.id AND d.workspace_id = co.workspace_id AND d.deleted_at IS NULL AND d.stage NOT IN ('won', 'lost')) AS open_value
             FROM companies co WHERE co.workspace_id = ? AND co.deleted_at IS NULL AND co.id = ?`,
          )
          .bind(workspaceId, recordId)
          .first<Record<string, unknown>>()

  if (!record) return fail(c, 'not_found', 'Not found.', 404)

  const activities = await db
    .prepare(
      `SELECT kind, body, created_at FROM activities
       WHERE workspace_id = ? AND deleted_at IS NULL AND ${recordType === 'deal' ? 'deal_id' : 'company_id'} = ?
       ORDER BY created_at DESC LIMIT 5`,
    )
    .bind(workspaceId, recordId)
    .all<{ kind: string; body: string; created_at: number }>()

  // Claim a call only once the record exists, but before the model runs, so two
  // concurrent drafts cannot both take the last one. A failure refunds it below.
  const allowance = await consumeAiCall(db, workspaceId)
  if (!allowance) {
    return planLimit(c, {
      metric: 'ai_calls',
      limit: AI_DAILY_CAP,
      used: AI_DAILY_CAP,
      status: 429,
      message: `This workspace has used its ${AI_DAILY_CAP} free-plan AI drafts for today. It resets at 00:00 UTC.`,
    })
  }

  const history: DraftActivity[] = activities.results.map((row) => ({ kind: row.kind, body: row.body, createdAt: Number(row.created_at) }))

  try {
    const text = await runAiDraft(c.env, buildDraftMessages(type as AiDraftType, recordType, record, history))
    // Only a completed draft is billed, and the global kill switch reads this row.
    await bumpUsage(db, workspaceId, { ai_calls: 1 })
    return privateJson(c, { text, remaining: allowance.remaining })
  } catch (error) {
    // A provider failure must not cost the workspace one of its 50 daily drafts:
    // the claimed call goes back. The refund is best-effort so a D1 hiccup cannot
    // turn the clean 503 below into a 500.
    await refundAiCall(db, workspaceId, allowance.day).catch(() => undefined)
    // The caller gets one stable 503: a retired model id, an exhausted Neuron
    // allowance and a capacity blip are all "try later" to them. The reason goes
    // to Workers Logs so the operator can tell those apart — the prompt and the
    // record are never logged.
    log('error', 'ai_draft_failed', {
      requestId: c.get('requestId'),
      instanceId: instanceId(c.env, c.req.url),
      workspaceId,
      model: AI_MODEL,
      message: error instanceof Error ? error.message : String(error),
    })
    return fail(c, 'ai_unavailable', 'The model could not answer just now. Try again in a moment.', 503)
  }
})
