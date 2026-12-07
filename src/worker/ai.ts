// Workers AI drafting. The binding is optional: without it the API answers
// `503 ai_unavailable` and the UI hides every AI button. A workspace gets a hard
// daily number of calls, claimed with one conditional upsert so two concurrent
// requests cannot both take the last one.

import type { AiDraftType } from '../shared/types'
import type { Env } from './env'
import { FREE_LIMITS, utcDay } from './limits'

export const AI_DAILY_CAP = FREE_LIMITS.aiCallsPerDay

/**
 * The catalog model drafts are written with. Cloudflare retires Workers AI models
 * on a published schedule: `@cf/meta/llama-3.1-8b-instruct` was deprecated on
 * 2026-05-30 and has answered `410` / code `5028` since, which the catch-all in
 * the route reported as a blank "model could not answer". Gemma 4's 4B-active
 * mixture is the catalog's small/fast pick and fits the 10k Neurons/day free
 * allocation at a 50-draft cap. Check it against
 * https://developers.cloudflare.com/workers-ai/models/ before changing it.
 */
export const AI_MODEL = '@cf/google/gemma-4-26b-a4b-it'

/**
 * Takes one call from the workspace's daily allowance. Returns null when the
 * cap is already spent; the UPDATE is guarded, so the count never exceeds it.
 */
export async function consumeAiCall(db: D1Database, workspaceId: string): Promise<{ remaining: number; day: string } | null> {
  const day = utcDay()
  const claimed = await db
    .prepare(
      `INSERT INTO ai_usage (workspace_id, day, count) VALUES (?, ?, 1)
       ON CONFLICT(workspace_id, day) DO UPDATE SET count = count + 1 WHERE count < ?`,
    )
    .bind(workspaceId, day, AI_DAILY_CAP)
    .run()
  if (!claimed.meta.changes) return null

  const row = await db.prepare(`SELECT count FROM ai_usage WHERE workspace_id = ? AND day = ?`).bind(workspaceId, day).first<{ count: number }>()
  return { remaining: Math.max(0, AI_DAILY_CAP - Number(row?.count ?? AI_DAILY_CAP)), day }
}

/**
 * Hands a claimed call back when the provider fails, so an outage or a retired
 * model never costs a workspace one of its daily drafts. The day is the one the
 * claim landed in, so a draft that spans midnight still refunds its own window;
 * the `count > 0` guard means a duplicate refund can never drive the counter
 * negative (and a cap already spent by other requests is left untouched).
 */
export async function refundAiCall(db: D1Database, workspaceId: string, day: string): Promise<void> {
  await db.prepare(`UPDATE ai_usage SET count = count - 1 WHERE workspace_id = ? AND day = ? AND count > 0`).bind(workspaceId, day).run()
}

export interface DraftActivity {
  kind: string
  body: string
  createdAt: number
}

const INSTRUCTIONS: Record<AiDraftType, string> = {
  followup:
    'Write a short, warm follow-up email to this contact. Plain text, no subject line, no placeholders like [Name], at most 120 words.',
  summary:
    'Summarize this company account for a teammate: what it is, where the deals stand and what needs attention. Plain text, at most 120 words.',
  next_step:
    'Suggest the single best next step for this deal and say why, in one or two plain-text sentences. Be specific and actionable.',
}

/**
 * Builds the prompt from the record's fields plus its last five activities.
 * Only the caller's record is passed in; the query that fetched it filters by
 * workspace, so no other tenant's text can appear here.
 */
export function buildDraftMessages(
  type: AiDraftType,
  recordType: 'deal' | 'company',
  record: Record<string, unknown>,
  activities: DraftActivity[],
): { role: 'system' | 'user'; content: string }[] {
  const history = activities
    .slice(0, 5)
    .map((activity) => `- ${new Date(activity.createdAt).toISOString().slice(0, 10)} ${activity.kind}: ${activity.body.replace(/\s+/g, ' ').slice(0, 400)}`)
    .join('\n')

  return [
    {
      role: 'system',
      content: `You are a CRM assistant. ${INSTRUCTIONS[type]} Reply with the draft only, no preamble. Never invent facts or names that are not in the record.`,
    },
    {
      role: 'user',
      content: `Record type: ${recordType}\nRecord:\n${JSON.stringify(record, null, 2)}\n\nLast activities:\n${history || '(none)'}`,
    },
  ]
}

/** Runs the model and returns its text; throws when the binding fails. */
export async function runAiDraft(env: Env, messages: { role: 'system' | 'user'; content: string }[]): Promise<string> {
  if (!env.AI) throw new Error('ai_unavailable')
  const result = await env.AI.run(AI_MODEL, {
    messages,
    max_completion_tokens: 400,
    // A 120-word draft needs no chain of thought; leaving the model's default
    // thinking on spends Neurons (and latency) on text the user never sees.
    chat_template_kwargs: { enable_thinking: false },
  })
  const legacy = typeof result?.response === 'string' ? result.response : ''
  const choice = result?.choices?.[0]?.message?.content
  const text = (legacy || (typeof choice === 'string' ? choice : '')).trim()
  if (!text) throw new Error('ai_empty')
  return text
}
