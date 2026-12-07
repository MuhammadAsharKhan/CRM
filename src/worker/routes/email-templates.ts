import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import { id, mapEmailTemplate, now } from '../db'
import { mailtoDraft, emailProvider, memberName, mergeContextFor, sendEmail } from '../email'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { claimDaily, FREE_LIMITS, platformStatus, planLimit, refundDaily, serviceBusy } from '../limits'
import { forbidUnless } from '../permissions'
import { renderEmail } from '../../shared/email'
import { parseEmailTemplate } from '../../shared/schemas'

/**
 * Email templates and the two things you do with one: preview it against a real
 * record, or send it. Sending never fails the request — without a provider the
 * response carries a `mailto:` draft instead.
 */
export const emailTemplates = new Hono<AppContext>()

const COLUMNS = `id, name, subject, body, created_by, created_at, updated_at`

async function loadTemplate(c: Context<AppContext>, templateId: string) {
  const row = await c
    .get('db')
    .prepare(`SELECT ${COLUMNS} FROM email_templates WHERE workspace_id = ? AND id = ?`)
    .bind(c.get('workspace').id, templateId)
    .first()
  return row ? mapEmailTemplate(row as Record<string, unknown>) : null
}

/** The record a preview or send is rendered against. */
function readTarget(body: Record<string, unknown>): { contactId: string | null; dealId: string | null } | null {
  const contactId = typeof body.contactId === 'string' && body.contactId ? body.contactId : null
  const dealId = typeof body.dealId === 'string' && body.dealId ? body.dealId : null
  if (!contactId && !dealId) return null
  return { contactId, dealId }
}

emailTemplates.get('/', async (c) => {
  const rows = await c
    .get('db')
    .prepare(`SELECT ${COLUMNS} FROM email_templates WHERE workspace_id = ? ORDER BY name ASC`)
    .bind(c.get('workspace').id)
    .all()
  return privateJson(c, { items: (rows.results as Record<string, unknown>[]).map(mapEmailTemplate) })
})

emailTemplates.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseEmailTemplate(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const t = now()
  const templateId = id()
  await c
    .get('db')
    .prepare(
      `INSERT INTO email_templates (id, workspace_id, name, subject, body, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(templateId, c.get('workspace').id, parsed.value.name, parsed.value.subject, parsed.value.body, c.get('identity').userId, t, t)
    .run()
  return privateJson(c, { template: await loadTemplate(c, templateId) }, 201)
})

emailTemplates.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const existing = await loadTemplate(c, c.req.param('id'))
  if (!existing) return fail(c, 'not_found', 'Not found.', 404)
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseEmailTemplate(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  await c
    .get('db')
    .prepare(`UPDATE email_templates SET name = ?, subject = ?, body = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
    .bind(parsed.value.name ?? existing.name, parsed.value.subject ?? existing.subject, parsed.value.body ?? existing.body, now(), c.get('workspace').id, existing.id)
    .run()
  return privateJson(c, { template: await loadTemplate(c, existing.id) })
})

emailTemplates.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  await c
    .get('db')
    .prepare(`DELETE FROM email_templates WHERE workspace_id = ? AND id = ?`)
    .bind(c.get('workspace').id, c.req.param('id'))
    .run()
  return privateJson(c, { ok: true })
})

/** Renders against a real contact/deal so the editor shows what will be sent. */
emailTemplates.post('/:id/preview', async (c) => {
  const template = await loadTemplate(c, c.req.param('id'))
  if (!template) return fail(c, 'not_found', 'Not found.', 404)
  const json = await readJson(c)
  const target = readTarget(json.ok ? ((json.body ?? {}) as Record<string, unknown>) : {})
  if (!target) return fail(c, 'validation_error', 'Choose a contact or deal to preview with.', 400, { contactId: 'Required.' })

  const context = await mergeContextFor(c.get('db'), c.get('workspace').id, target, await memberName(c.get('db'), c.get('workspace').id, c.get('identity').userId))
  return privateJson(c, renderEmail(template, context))
})

/** Sends the rendered template when a provider key exists, else drafts it. */
emailTemplates.post('/:id/send', async (c) => {
  const template = await loadTemplate(c, c.req.param('id'))
  if (!template) return fail(c, 'not_found', 'Not found.', 404)
  const json = await readJson(c)
  const target = readTarget(json.ok ? ((json.body ?? {}) as Record<string, unknown>) : {})
  if (!target?.contactId) return fail(c, 'validation_error', 'Choose a contact to send to.', 400, { contactId: 'Required.' })

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const contact = await db
    .prepare(`SELECT email FROM contacts WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, target.contactId)
    .first<{ email: string | null }>()
  if (!contact) return fail(c, 'not_found', 'Not found.', 404)
  if (!contact.email) return fail(c, 'validation_error', 'That contact has no email address.', 400, { contactId: 'Add an email address first.' })

  const context = await mergeContextFor(db, workspaceId, target, await memberName(db, workspaceId, c.get('identity').userId))
  const rendered = renderEmail(template, context)
  const mailto = mailtoDraft(contact.email, rendered.subject, rendered.text)

  if (!emailProvider(c.env)) {
    return privateJson(c, { sent: false, reason: 'No email provider is configured.', subject: rendered.subject, text: rendered.text, mailto })
  }

  // A real send is expensive: the platform kill switch comes first, then the
  // workspace's daily SMTP allowance. A mailto draft costs nothing and is never
  // blocked by either.
  const platform = await platformStatus(db)
  if (platform.degraded) return serviceBusy(c, platform)
  // The claim's own timestamp goes to the refund below, so a send that fails after
  // 00:00 UTC gives its unit back to the day it was taken from.
  const claimedAt = Date.now()
  if (!(await claimDaily(db, workspaceId, 'emails', FREE_LIMITS.emailsPerDay, claimedAt))) {
    return planLimit(c, {
      metric: 'emails',
      limit: FREE_LIMITS.emailsPerDay,
      used: FREE_LIMITS.emailsPerDay,
      status: 429,
      message: `This workspace has sent its ${FREE_LIMITS.emailsPerDay} free-plan emails for today. Send a draft from your own mail app, or wait until 00:00 UTC.`,
    })
  }

  const result = await sendEmail(c.env, { to: contact.email, subject: rendered.subject, text: rendered.text, html: rendered.html })
  // The allowance is for delivered mail; a provider failure gives the unit back.
  // Best-effort, so a D1 hiccup cannot turn the clean `sent: false` into a 500.
  if (!result.sent) await refundDaily(db, workspaceId, 'emails', claimedAt).catch(() => undefined)
  if (result.sent) {
    await db
      .prepare(
        `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, direction, created_at)
         VALUES (?, ?, 'email', ?, ?, ?, NULL, ?, 'out', ?)`,
      )
      .bind(id(), workspaceId, `${rendered.subject}\n${rendered.text}`.slice(0, 2000), target.contactId, target.dealId, c.get('identity').userId, now())
      .run()
  }
  return privateJson(c, {
    sent: result.sent,
    ...(result.sent ? { provider: result.provider } : { reason: result.reason }),
    subject: rendered.subject,
    text: rendered.text,
    mailto,
  })
})
