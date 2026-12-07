// Scheduled work. Cloudflare Cron Triggers call `scheduled` with the pattern that
// fired; each job is bounded (LIMIT, batched writes) and safe to re-run, because
// every step claims its row before doing anything with a side effect.
import { id, now } from './db'
import { emailProvider, mergeContextFor, sendEmail } from './email'
import type { Env } from './env'
import { resetDemoWorkspace } from './routes/demo'
import { purgeTrash } from './routes/trash'
import { renderEmail } from '../shared/email'
import { CLOSED_STAGES, stepsFor, type StepRow } from './sequences'
import { claimDaily, FREE_LIMITS, platformStatus, pruneUsageCounters, refundDaily } from './limits'
import { processWebhookDeliveries } from './webhooks'

export const CRON_SEQUENCES = '*/15 * * * *'
export const CRON_ROTTING = '0 7 * * *'
export const CRON_DEMO = '0 3 * * *'

const DAY_MS = 86_400_000
/** Due enrollments handled per run: 200 rows stays far inside the D1 write budget. */
const SEQUENCE_BATCH = 200
const ROT_BATCH = 500

function log(job: string, detail: Record<string, unknown>) {
  console.log(JSON.stringify({ event: 'cron', job, ...detail }))
}

interface DueEnrollment {
  id: string
  workspace_id: string
  sequence_id: string
  contact_id: string
  deal_id: string | null
  current_step: number
  sequence_name: string
}

/**
 * Runs one cadence step for every due enrollment: create the task or send the
 * email, then advance. Advancing is claimed with a single guarded UPDATE first,
 * so a retried run skips rather than repeats a step.
 */
export async function runSequences(env: Env, at = Date.now()): Promise<{ processed: number; completed: number }> {
  if (!env.DB) return { processed: 0, completed: 0 }
  const db = env.DB

  const due = await db
    .prepare(
      `SELECT e.id, e.workspace_id, e.sequence_id, e.contact_id, e.deal_id, e.current_step, s.name AS sequence_name
       FROM sequence_enrollments e JOIN sequences s ON s.id = e.sequence_id
       WHERE e.status = 'active' AND s.active = 1 AND e.next_run_at IS NOT NULL AND e.next_run_at <= ?
       ORDER BY e.next_run_at ASC LIMIT ?`,
    )
    .bind(at, SEQUENCE_BATCH)
    .all<DueEnrollment>()

  if (!due.results.length) {
    log('sequences', { processed: 0, completed: 0 })
    return { processed: 0, completed: 0 }
  }

  const stepCache = new Map<string, StepRow[]>()
  // One read for the whole run: every step shares the deployment's decision.
  const paused = (await platformStatus(db, at)).degraded
  let processed = 0
  let completed = 0

  for (const enrollment of due.results) {
    let steps = stepCache.get(enrollment.sequence_id)
    if (!steps) {
      steps = await stepsFor(db, enrollment.sequence_id)
      stepCache.set(enrollment.sequence_id, steps)
    }

    const step = steps[enrollment.current_step]
    const next = step ? steps[enrollment.current_step + 1] : undefined
    // Nothing left to run: finish the cadence without executing anything.
    if (!step) {
      await db
        .prepare(
          `UPDATE sequence_enrollments SET status = 'completed', next_run_at = NULL, updated_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'active' AND current_step = ?`,
        )
        .bind(at, enrollment.id, enrollment.workspace_id, enrollment.current_step)
        .run()
      completed++
      continue
    }

    const nextRunAt = next ? at + next.delay_days * DAY_MS : null
    const claim = await db
      .prepare(
        `UPDATE sequence_enrollments
         SET current_step = ?, next_run_at = ?, status = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND status = 'active' AND current_step = ?`,
      )
      .bind(
        enrollment.current_step + 1,
        nextRunAt,
        next ? 'active' : 'completed',
        at,
        enrollment.id,
        enrollment.workspace_id,
        enrollment.current_step,
      )
      .run()
    // Somebody stopped the enrollment between the SELECT and here.
    if (!claim.meta.changes) continue

    processed++
    if (!next) completed++
    await executeStep(db, env, enrollment, step, at, paused)
  }

  log('sequences', { processed, completed })
  return { processed, completed }
}

/** The side effect of one step: a task, or an email (sent when configured). */
async function executeStep(
  db: D1Database,
  env: Env,
  enrollment: DueEnrollment,
  step: StepRow,
  at: number,
  paused: boolean,
): Promise<void> {
  const contact = await db
    .prepare(`SELECT first_name, last_name, email FROM contacts WHERE workspace_id = ? AND deleted_at IS NULL AND id = ?`)
    .bind(enrollment.workspace_id, enrollment.contact_id)
    .first<{ first_name: string; last_name: string; email: string | null }>()
  if (!contact) return

  const contactName = `${contact.first_name} ${contact.last_name}`.trim()

  if (step.create_task) {
    await db.batch([
      db
        .prepare(
          `INSERT INTO tasks (id, workspace_id, title, due_at, done_at, contact_id, deal_id, assignee_id, created_by, updated_by, created_at)
           VALUES (?, ?, ?, ?, NULL, ?, ?, NULL, NULL, NULL, ?)`,
        )
        .bind(id(), enrollment.workspace_id, `${enrollment.sequence_name}: follow up with ${contactName}`, at, enrollment.contact_id, enrollment.deal_id, at),
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
           VALUES (?, ?, 'note', ?, ?, ?, NULL, NULL, ?)`,
        )
        .bind(id(), enrollment.workspace_id, `Cadence “${enrollment.sequence_name}” created a follow-up task`, enrollment.contact_id, enrollment.deal_id, at),
    ])
    return
  }

  if (!step.template_id) return
  const template = await db
    .prepare(`SELECT subject, body FROM email_templates WHERE workspace_id = ? AND id = ?`)
    .bind(enrollment.workspace_id, step.template_id)
    .first<{ subject: string; body: string }>()
  if (!template) return

  const context = await mergeContextFor(db, enrollment.workspace_id, { contactId: enrollment.contact_id, dealId: enrollment.deal_id }, '')
  const rendered = renderEmail(template, context)
  let outcome = 'drafted'
  if (contact.email && emailProvider(env)) {
    if (paused) {
      // The deployment is near a platform cap: keep the draft, send nothing.
      outcome = 'draft kept: the service paused sending for today'
    } else if (!(await claimDaily(db, enrollment.workspace_id, 'emails', FREE_LIMITS.emailsPerDay, at))) {
      outcome = 'draft kept: the workspace used its 100 emails for today'
    } else {
      const result = await sendEmail(env, { to: contact.email, subject: rendered.subject, html: rendered.html, text: rendered.text })
      // Best-effort: a counter hiccup must not strand the whole cron run.
      if (!result.sent) await refundDaily(db, enrollment.workspace_id, 'emails', at).catch(() => undefined)
      outcome = result.sent ? `sent via ${result.provider}` : `draft kept: ${result.reason}`
    }
  } else if (!contact.email) {
    outcome = 'draft kept: the contact has no email address'
  }

  await db
    .prepare(
      `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, direction, created_at)
       VALUES (?, ?, 'email', ?, ?, ?, NULL, NULL, 'out', ?)`,
    )
    .bind(id(), enrollment.workspace_id, `${rendered.subject}\n${rendered.text}`.slice(0, 2000), enrollment.contact_id, enrollment.deal_id, at)
    .run()
  log('sequence-step', { enrollment: enrollment.id, outcome })
}

interface RottingDeal {
  id: string
  workspace_id: string
  title: string
  assignee_id: string | null
  next_step: string | null
}

/**
 * Flags deals that have a due next step and no activity for the workspace's
 * `rot_days`, then notifies the assignee. `rot_flagged_at` is the guard: it is
 * cleared by any new activity, and only unflagged deals are selected.
 */
export async function runRotting(env: Env, at = Date.now()): Promise<{ flagged: number; notified: number }> {
  if (!env.DB) return { flagged: 0, notified: 0 }
  const db = env.DB

  const stale = await db
    .prepare(
      `SELECT d.id, d.workspace_id, d.title, d.assignee_id, d.next_step
       FROM deals d JOIN workspaces w ON w.id = d.workspace_id AND d.deleted_at IS NULL
       WHERE d.rot_flagged_at IS NULL
         AND d.next_step_at IS NOT NULL AND d.next_step_at < ?
         AND d.stage NOT IN (${CLOSED_STAGES.map(() => '?').join(', ')})
         AND COALESCE(
               (SELECT MAX(a.created_at) FROM activities a WHERE a.deal_id = d.id AND a.workspace_id = d.workspace_id AND a.deleted_at IS NULL),
               d.updated_at
             ) < ? - (w.rot_days * ${DAY_MS})
       ORDER BY d.updated_at ASC LIMIT ?`,
    )
    .bind(at, ...CLOSED_STAGES, at, ROT_BATCH)
    .all<RottingDeal>()

  if (!stale.results.length) {
    log('rotting', { flagged: 0, notified: 0 })
    return { flagged: 0, notified: 0 }
  }

  let notified = 0
  for (let offset = 0; offset < stale.results.length; offset += 50) {
    const slice = stale.results.slice(offset, offset + 50)
    const statements: D1PreparedStatement[] = []
    for (const deal of slice) {
      statements.push(
        db.prepare(`UPDATE deals SET rot_flagged_at = ? WHERE id = ? AND workspace_id = ? AND rot_flagged_at IS NULL`).bind(at, deal.id, deal.workspace_id),
      )
      if (deal.assignee_id) {
        const body = deal.next_step ? `Next step: ${deal.next_step}` : 'It has no next step.'
        statements.push(
          db
            .prepare(
              `INSERT INTO notifications (id, workspace_id, user_id, type, title, body, link, read_at, created_at)
               VALUES (?, ?, ?, 'rotting', ?, ?, ?, NULL, ?)`,
            )
            .bind(id(), deal.workspace_id, deal.assignee_id, `“${deal.title}” is going cold`, body, `/deals?deal=${deal.id}`, at),
        )
        notified++
      }
    }
    await db.batch(statements)
  }

  log('rotting', { flagged: stale.results.length, notified })
  return { flagged: stale.results.length, notified }
}

/** The nightly demo reset that predates the automation jobs. */
export async function runDemoReset(env: Env): Promise<void> {
  if (!env.DB) return
  await resetDemoWorkspace(env)
  log('demo-reset', { at: now() })
}

/** Routes one cron trigger to its job. Unknown patterns are logged, not guessed. */
export async function runScheduled(cron: string, env: Env): Promise<void> {
  switch (cron) {
    case CRON_SEQUENCES:
      await runSequences(env)
      // Webhook deliveries share the 15-minute window; the queue is claim-guarded.
      // A delivery failure must not abort the job or skip anything else.
      await processWebhookDeliveries(env).catch((error: unknown) => {
        log('webhooks', { error: error instanceof Error ? error.message : String(error) })
      })
      return
    case CRON_ROTTING:
      await runRotting(env)
      return
    case CRON_DEMO:
      await runDemoReset(env)
      // Nightly housekeeping: usage counters older than the retention window go,
      // and trashed rows past their 30 days are purged (R2 objects included), each
      // in a bounded batch so the job never runs long.
      log('usage-prune', { pruned: await pruneUsageCounters(env) })
      log('trash-purge', { ...(await purgeTrash(env)) })
      return
    default:
      log('unknown-cron', { cron })
  }
}

