import { Hono } from 'hono'

import { privateJson } from '../auth'
import { id, mapSequenceEnrollment, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import { stopEnrollments } from '../sequences'
import { parseEnroll, parseSequence } from '../../shared/schemas'
import type { Sequence, SequenceStep } from '../../shared/types'

const DAY_MS = 86_400_000

interface StepRow {
  id: string
  position: number
  delay_days: number
  template_id: string | null
  template_name: string | null
  create_task: number
}

async function sequenceList(db: D1Database, workspaceId: string): Promise<Sequence[]> {
  const [sequences, steps, counts] = await db.batch([
    db.prepare(`SELECT id, name, active, created_at, updated_at FROM sequences WHERE workspace_id = ? ORDER BY name ASC`).bind(workspaceId),
    db
      .prepare(
        `SELECT s.sequence_id, s.id, s.position, s.delay_days, s.template_id, t.name AS template_name, s.create_task
         FROM sequence_steps s LEFT JOIN email_templates t ON t.id = s.template_id AND t.workspace_id = s.workspace_id
         WHERE s.workspace_id = ? ORDER BY s.sequence_id, s.position ASC`,
      )
      .bind(workspaceId),
    db
      .prepare(`SELECT sequence_id, COUNT(*) AS n FROM sequence_enrollments WHERE workspace_id = ? AND status = 'active' GROUP BY sequence_id`)
      .bind(workspaceId),
  ])
  const stepsBy = new Map<string, SequenceStep[]>()
  for (const row of steps.results as (StepRow & { sequence_id: string })[]) {
    const list = stepsBy.get(row.sequence_id) ?? []
    list.push({
      id: row.id,
      position: Number(row.position),
      delayDays: Number(row.delay_days),
      templateId: row.template_id,
      templateName: row.template_name,
      createTask: Number(row.create_task) === 1,
    })
    stepsBy.set(row.sequence_id, list)
  }
  const activeBy = new Map((counts.results as { sequence_id: string; n: number }[]).map((row) => [row.sequence_id, Number(row.n)]))
  return (sequences.results as Record<string, unknown>[]).map((row) => ({
    id: row.id as string,
    name: row.name as string,
    active: Number(row.active) === 1,
    steps: stepsBy.get(row.id as string) ?? [],
    activeCount: activeBy.get(row.id as string) ?? 0,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }))
}

/** Validates that every template in a step list belongs to this workspace. */
async function foreignTemplates(db: D1Database, workspaceId: string, templateIds: string[]): Promise<boolean> {
  if (!templateIds.length) return false
  const placeholders = templateIds.map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT COUNT(*) AS n FROM email_templates WHERE workspace_id = ? AND id IN (${placeholders})`)
    .bind(workspaceId, ...templateIds)
    .first<{ n: number }>()
  return Number(rows?.n ?? 0) !== new Set(templateIds).size
}

export const sequences = new Hono<AppContext>()

sequences.get('/', async (c) => privateJson(c, { items: await sequenceList(c.get('db'), c.get('workspace').id) }))

sequences.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseSequence(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const steps = parsed.value.steps ?? []
  if (await foreignTemplates(db, workspaceId, steps.map((step) => step.templateId).filter((value): value is string => Boolean(value)))) {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { steps: 'One of those templates does not exist.' })
  }

  const t = now()
  const sequenceId = id()
  await db.batch([
    db
      .prepare(`INSERT INTO sequences (id, workspace_id, name, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(sequenceId, workspaceId, parsed.value.name, parsed.value.active ? 1 : 0, t, t),
    ...steps.map((step, index) =>
      db
        .prepare(
          `INSERT INTO sequence_steps (id, sequence_id, workspace_id, position, delay_days, template_id, create_task)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id(), sequenceId, workspaceId, index, step.delayDays, step.templateId, step.createTask ? 1 : 0),
    ),
  ])
  const created = (await sequenceList(db, workspaceId)).find((item) => item.id === sequenceId) ?? null
  return privateJson(c, { sequence: created }, 201)
})

sequences.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const sequenceId = c.req.param('id')
  const existing = await db.prepare(`SELECT id, name, active FROM sequences WHERE workspace_id = ? AND id = ?`).bind(workspaceId, sequenceId).first<{ id: string; name: string; active: number }>()
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseSequence(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const steps = parsed.value.steps
  if (steps && (await foreignTemplates(db, workspaceId, steps.map((step) => step.templateId).filter((value): value is string => Boolean(value))))) {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { steps: 'One of those templates does not exist.' })
  }

  const t = now()
  const statements = [
    db
      .prepare(`UPDATE sequences SET name = ?, active = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
      .bind(parsed.value.name ?? existing.name, (parsed.value.active ?? Number(existing.active) === 1) ? 1 : 0, t, workspaceId, sequenceId),
  ]
  if (steps) {
    statements.push(db.prepare(`DELETE FROM sequence_steps WHERE workspace_id = ? AND sequence_id = ?`).bind(workspaceId, sequenceId))
    for (const [index, step] of steps.entries()) {
      statements.push(
        db
          .prepare(
            `INSERT INTO sequence_steps (id, sequence_id, workspace_id, position, delay_days, template_id, create_task)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id(), sequenceId, workspaceId, index, step.delayDays, step.templateId, step.createTask ? 1 : 0),
      )
    }
  }
  await db.batch(statements)
  const updated = (await sequenceList(db, workspaceId)).find((item) => item.id === sequenceId) ?? null
  return privateJson(c, { sequence: updated })
})

sequences.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  await c.get('db').prepare(`DELETE FROM sequences WHERE workspace_id = ? AND id = ?`).bind(c.get('workspace').id, c.req.param('id')).run()
  return privateJson(c, { ok: true })
})

/**
 * Enrolls contacts (and optionally a deal) at step 0. The first step runs after
 * its own delay; re-enrolling a contact already live in the cadence is a no-op
 * thanks to the partial unique index.
 */
sequences.post('/:id/enroll', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const sequenceId = c.req.param('id')
  const sequence = await db.prepare(`SELECT id FROM sequences WHERE workspace_id = ? AND id = ?`).bind(workspaceId, sequenceId).first<{ id: string }>()
  if (!sequence) return fail(c, 'not_found', 'Not found.', 404)

  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseEnroll(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)

  const placeholders = parsed.value.contactIds.map(() => '?').join(', ')
  const contacts = await db
    .prepare(`SELECT id FROM contacts WHERE workspace_id = ? AND id IN (${placeholders})`)
    .bind(workspaceId, ...parsed.value.contactIds)
    .all<{ id: string }>()
  const known = new Set(contacts.results.map((row) => row.id))
  const missing = parsed.value.contactIds.filter((contactId) => !known.has(contactId))
  if (missing.length) return fail(c, 'not_found', 'Not found.', 404)

  let dealId: string | null = null
  if (parsed.value.dealId) {
    const deal = await db.prepare(`SELECT id FROM deals WHERE workspace_id = ? AND id = ?`).bind(workspaceId, parsed.value.dealId).first<{ id: string }>()
    if (!deal) return fail(c, 'not_found', 'Not found.', 404)
    dealId = deal.id
  }

  const firstStep = await db
    .prepare(`SELECT delay_days FROM sequence_steps WHERE workspace_id = ? AND sequence_id = ? ORDER BY position ASC LIMIT 1`)
    .bind(workspaceId, sequenceId)
    .first<{ delay_days: number }>()
  if (!firstStep) return fail(c, 'validation_error', 'Add a step before enrolling anyone.', 400, { steps: 'This cadence has no steps.' })

  const t = now()
  const results = await db.batch(
    parsed.value.contactIds.map((contactId) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO sequence_enrollments
             (id, workspace_id, sequence_id, contact_id, deal_id, current_step, next_run_at, status, stopped_reason, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, 'active', NULL, ?, ?)`,
        )
        .bind(id(), workspaceId, sequenceId, contactId, dealId, t + Number(firstStep.delay_days) * DAY_MS, t, t),
    ),
  )
  const enrolled = results.reduce((sum, result) => sum + Number(result.meta.changes ?? 0), 0)
  return privateJson(c, { enrolled, skipped: parsed.value.contactIds.length - enrolled }, 201)
})

/** Enrollments for one contact/deal, or the whole workspace when unfiltered. */
sequences.get('/enrollments', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const params = new URL(c.req.url).searchParams
  const where = ['e.workspace_id = ?']
  const binds: unknown[] = [workspaceId]
  const contactId = params.get('contactId')
  const dealId = params.get('dealId')
  if (contactId) {
    where.push('e.contact_id = ?')
    binds.push(contactId)
  }
  if (dealId) {
    where.push('e.deal_id = ?')
    binds.push(dealId)
  }
  const rows = await db
    .prepare(
      `SELECT e.*, s.name AS sequence_name,
         CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
         d.title AS deal_title
       FROM sequence_enrollments e
       JOIN sequences s ON s.id = e.sequence_id AND s.workspace_id = e.workspace_id
       LEFT JOIN contacts ct ON ct.id = e.contact_id AND ct.workspace_id = e.workspace_id
       LEFT JOIN deals d ON d.id = e.deal_id AND d.workspace_id = e.workspace_id
       WHERE ${where.join(' AND ')} ORDER BY e.created_at DESC LIMIT 200`,
    )
    .bind(...binds)
    .all()
  return privateJson(c, { items: (rows.results as Record<string, unknown>[]).map(mapSequenceEnrollment) })
})

/** Stops one enrollment by hand; cron and replies use the same status. */
sequences.post('/enrollments/:id/stop', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const enrollment = await db
    .prepare(`SELECT contact_id, deal_id FROM sequence_enrollments WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, c.req.param('id'))
    .first<{ contact_id: string; deal_id: string | null }>()
  if (!enrollment) return fail(c, 'not_found', 'Not found.', 404)
  await stopEnrollments(db, workspaceId, { contactId: enrollment.contact_id, dealId: enrollment.deal_id ?? undefined }, 'Stopped by a teammate')
  return privateJson(c, { ok: true })
})
