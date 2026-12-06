import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import { hueFor, id, now, requireDb } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { FREE_LIMITS, planLimit, recordCount } from '../limits'
import { forbidUnless } from '../permissions'
import { defaultPipelineId, stagesFor } from '../pipelines'
import { parseLeadForm } from '../../shared/schemas'
import type { LeadForm, LeadFormField } from '../../shared/types'

/**
 * Web-to-lead forms.
 *
 * A form belongs to one workspace and is reachable at `/f/<slug>`, which is the
 * only thing a public visitor knows: the workspace comes from the slug, never
 * from the request. Submissions are rate-limited per IP, silently dropped when
 * the honeypot is filled, and stored with the contact they created.
 */

const FIELD_LIMIT = 10
/** Twenty submissions a minute per address is generous for a human, useless for a bot. */
const RATE_LIMIT = 20
const RATE_WINDOW_MS = 60_000

interface FormRow {
  id: string
  workspace_id: string
  name: string
  slug: string
  fields: string
  redirect_url: string | null
  honeypot: string
  active: number
  create_deal: number
  created_at: number
}

const parseFields = (raw: string): LeadFormField[] => {
  try {
    const parsed = JSON.parse(raw) as unknown
    return Array.isArray(parsed) ? (parsed as LeadFormField[]) : []
  } catch {
    return []
  }
}

const mapForm = (row: FormRow, submissions?: number): LeadForm => ({
  id: row.id,
  name: row.name,
  slug: row.slug,
  fields: parseFields(row.fields),
  redirectUrl: row.redirect_url,
  honeypot: row.honeypot,
  active: Number(row.active) === 1,
  createDeal: Number(row.create_deal) === 1,
  createdAt: Number(row.created_at),
  ...(submissions === undefined ? {} : { submissions }),
})

const FORM_COLUMNS = `id, workspace_id, name, slug, fields, redirect_url, honeypot, active, create_deal, created_at`

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

/** A minimal standalone page: no app bundle, no framework, works on a phone. */
function page(title: string, body: string): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
         font: 15px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
         background: #f6f6f7; color: #18181b; }
  main { width: 100%; max-width: 460px; background: #fff; border: 1px solid #e4e4e7;
         border-radius: 16px; padding: 28px; box-shadow: 0 1px 2px rgb(24 24 27 / 0.06); }
  h1 { margin: 0 0 4px; font-size: 20px; letter-spacing: -0.01em; }
  p.sub { margin: 0 0 20px; color: #71717a; font-size: 13.5px; }
  label { display: block; margin-bottom: 6px; font-size: 13px; font-weight: 500; }
  .field { margin-bottom: 14px; }
  input, textarea, select { width: 100%; padding: 9px 11px; border: 1px solid #d4d4d8;
         border-radius: 9px; font: inherit; background: #fff; }
  input:focus, textarea:focus, select:focus { outline: none; border-color: #18181b; box-shadow: 0 0 0 3px rgb(24 24 27 / 0.1); }
  button { width: 100%; padding: 10px 14px; border: 0; border-radius: 9px; background: #18181b;
           color: #fff; font: inherit; font-weight: 500; cursor: pointer; }
  button:hover { background: #26262c; }
  .hp { position: absolute; left: -9999px; height: 0; overflow: hidden; }
  .done { text-align: center; }
</style>
</head>
<body><main>${body}</main></body>
</html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } },
  )
}

async function formBySlug(db: D1Database, slug: string): Promise<FormRow | null> {
  // tenant-global: the slug is the public capability; the workspace comes from the row, never from the client.
  return db.prepare(`SELECT ${FORM_COLUMNS} FROM lead_forms WHERE slug = ?`).bind(slug).first<FormRow>()
}

/** `GET /f/:slug` — the public page a visitor lands on. */
export async function leadFormPage(c: Context<AppContext>): Promise<Response> {
  const db = c.env.DB
  if (!db) return page('Unavailable', '<h1>This form is not available</h1>')
  const row = await formBySlug(db, c.req.param('slug') ?? '')
  if (!row || Number(row.active) !== 1) {
    return new Response(page('Form not found', '<h1>This form is not available</h1><p class="sub">Check the link, or ask for a new one.</p>').body, {
      status: 404,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
    })
  }

  const fields = parseFields(row.fields).slice(0, FIELD_LIMIT)
  const inputs = fields
    .map((field) => {
      const name = escapeHtml(field.key)
      const label = `${escapeHtml(field.label)}${field.required ? ' *' : ''}`
      const required = field.required ? ' required' : ''
      if (field.type === 'textarea') {
        return `<div class="field"><label for="${name}">${label}</label><textarea id="${name}" name="${name}" rows="4"${required}></textarea></div>`
      }
      if (field.type === 'select') {
        const options = (field.options ?? [])
          .map((option) => `<option value="${escapeHtml(option)}">${escapeHtml(option)}</option>`)
          .join('')
        return `<div class="field"><label for="${name}">${label}</label><select id="${name}" name="${name}"${required}><option value="">Choose…</option>${options}</select></div>`
      }
      const type = field.type === 'email' ? 'email' : field.type === 'tel' ? 'tel' : 'text'
      return `<div class="field"><label for="${name}">${label}</label><input id="${name}" name="${name}" type="${type}"${required} /></div>`
    })
    .join('')

  return page(
    row.name,
    `<h1>${escapeHtml(row.name)}</h1>
     <p class="sub">Tell us a little about yourself and we will be in touch.</p>
     <form method="post" action="/api/public/forms/${escapeHtml(row.slug)}">
       ${inputs}
       <div class="hp" aria-hidden="true">
         <label for="${escapeHtml(row.honeypot)}">Leave this empty</label>
         <input id="${escapeHtml(row.honeypot)}" name="${escapeHtml(row.honeypot)}" type="text" tabindex="-1" autocomplete="off" />
       </div>
       <button type="submit">Send</button>
     </form>`,
  )
}

/** Fixed-window limiter keyed by IP inside the form's workspace. */
async function limited(db: D1Database, workspaceId: string, ip: string): Promise<boolean> {
  const windowStart = Math.floor(Date.now() / RATE_WINDOW_MS) * RATE_WINDOW_MS
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (workspace_id, user_id, bucket, window_start, count) VALUES (?, ?, 'form', ?, 1)
       ON CONFLICT(workspace_id, user_id, bucket, window_start) DO UPDATE SET count = count + 1
       RETURNING count`,
    )
    .bind(workspaceId, `ip:${ip}`, windowStart)
    .first<{ count: number }>()
  return Number(row?.count ?? 1) > RATE_LIMIT
}

async function readSubmission(c: Context<AppContext>) {
  const type = c.req.header('content-type') ?? ''
  if (type.includes('application/json')) {
    try {
      const body = (await c.req.json()) as unknown
      return body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
    } catch {
      return {}
    }
  }
  const body = await c.req.parseBody()
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(body)) out[key] = typeof value === 'string' ? value : ''
  return out
}

/** `POST /api/public/forms/:slug` — the only unauthenticated write in the API. */
export const publicForms = new Hono<AppContext>()

// Public, but the database still has to exist and be migrated.
publicForms.use('*', requireDb)

publicForms.post('/:slug', async (c) => {
  const db = c.get('db')
  const row = await formBySlug(db, c.req.param('slug') ?? '')
  if (!row || Number(row.active) !== 1) return fail(c, 'not_found', 'That form does not exist.', 404)

  const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
  if (await limited(db, row.workspace_id, ip)) {
    const retryAfter = Math.max(1, Math.ceil((Math.floor(Date.now() / RATE_WINDOW_MS) * RATE_WINDOW_MS + RATE_WINDOW_MS - Date.now()) / 1000))
    c.header('Retry-After', String(retryAfter))
    return fail(c, 'rate_limited', 'Too many submissions. Try again in a minute.', 429)
  }

  const body = await readSubmission(c)
  // A bot fills every input it finds, including the hidden one. Answer 200 so it
  // does not learn, and write nothing.
  if (row.honeypot && String(body[row.honeypot] ?? '').trim() !== '') {
    return privateJson(c, { ok: true })
  }

  const fields = parseFields(row.fields)
  const values: Record<string, string> = {}
  for (const field of fields) {
    const value = String(body[field.key] ?? '').trim().slice(0, field.type === 'textarea' ? 2000 : 200)
    if (field.required && !value) {
      return fail(c, 'validation_error', `${field.label} is required.`, 400, { [field.key]: 'Required.' })
    }
    if (value) values[field.key] = value
  }
  const emailField = fields.find((field) => field.type === 'email' || field.key === 'email')
  const email = emailField ? (values[emailField.key] ?? '') : ''
  if (emailField?.required && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return fail(c, 'validation_error', 'That email address does not look right.', 400, { email: 'Must be an email address.' })
  }

  const nameKey = fields.find((field) => field.key === 'name')?.key ?? fields.find((field) => field.type === 'text')?.key
  const fullName = (nameKey ? values[nameKey] : '') || email.split('@')[0] || 'Website lead'
  const [firstName, ...rest] = fullName.split(/\s+/)
  const lastName = rest.join(' ')

  const t = now()
  const contactId = id()
  const workspaceId = row.workspace_id
  // A submission creates a contact and, when the form asks for one, a deal. Both
  // count against the workspace's 10,000-record free-plan cap.
  const records = await recordCount(db, workspaceId)
  if (records + 1 + (Number(row.create_deal) === 1 ? 1 : 0) > FREE_LIMITS.records) {
    return planLimit(c, {
      metric: 'records',
      limit: FREE_LIMITS.records,
      used: records,
      message: 'This form cannot accept more submissions: the workspace is at its free-plan record limit.',
    })
  }
  const statements = [
    db
      .prepare(
        `INSERT INTO contacts (id, workspace_id, first_name, last_name, email, phone, title, status, hue, last_activity_at, created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL, 'lead', ?, ?, NULL, NULL, ?, ?)`,
      )
      .bind(
        contactId,
        workspaceId,
        firstName.slice(0, 80),
        lastName.slice(0, 80),
        email || null,
        values.phone ? values.phone.slice(0, 40) : null,
        hueFor(fullName),
        t,
        t,
        t,
      ),
    db
      .prepare(
        `INSERT INTO activities (id, workspace_id, kind, body, contact_id, company_id, actor_id, created_at)
         VALUES (?, ?, 'created', ?, ?, NULL, NULL, ?)`,
      )
      .bind(id(), workspaceId, `Lead captured by ${row.name}`, contactId, t),
  ]

  let dealId: string | null = null
  if (Number(row.create_deal) === 1) {
    const pipelineId = await defaultPipelineId(db, workspaceId)
    const [firstStage] = await stagesFor(db, pipelineId)
    if (firstStage) {
      dealId = id()
      statements.push(
        db
          .prepare(
            `INSERT INTO deals (id, workspace_id, pipeline_id, title, contact_id, value, stage, position, close_date, created_by, updated_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 0, ?, 0, NULL, NULL, NULL, ?, ?)`,
          )
          .bind(dealId, workspaceId, pipelineId, `${fullName} — ${row.name}`.slice(0, 120), contactId, firstStage.key, t, t),
      )
    }
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO lead_form_submissions (id, workspace_id, form_id, contact_id, deal_id, payload, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'accepted', ?)`,
      )
      .bind(id(), workspaceId, row.id, contactId, dealId, JSON.stringify(values), t),
  )
  await db.batch(statements)

  if (row.redirect_url) return c.redirect(row.redirect_url, 303)
  return privateJson(c, { ok: true, contactId })
})

// Management ------------------------------------------------------------------

export const leadForms = new Hono<AppContext>()

async function withCounts(db: D1Database, workspaceId: string): Promise<LeadForm[]> {
  const rows = await db
    .prepare(
      `SELECT ${FORM_COLUMNS}, (SELECT COUNT(*) FROM lead_form_submissions s WHERE s.form_id = lead_forms.id) AS submissions
       FROM lead_forms WHERE workspace_id = ? ORDER BY created_at DESC`,
    )
    .bind(workspaceId)
    .all<FormRow & { submissions: number }>()
  return rows.results.map((row) => mapForm(row, Number(row.submissions)))
}

leadForms.get('/', async (c) => privateJson(c, { items: await withCounts(c.get('db'), c.get('workspace').id) }))

leadForms.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseLeadForm(json.body, 'create')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value
  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  // tenant-global: slugs are globally unique addresses (/f/<slug>), so the clash
  // check must look across workspaces; the row written below is the caller's own.
  const clash = await db.prepare(`SELECT 1 AS ok FROM lead_forms WHERE slug = ?`).bind(input.slug).first<{ ok: number }>()
  if (clash) return fail(c, 'validation_error', 'That form address is taken.', 400, { slug: 'Already used.' })

  const formId = id()
  const t = now()
  await db
    .prepare(
      `INSERT INTO lead_forms (id, workspace_id, name, slug, fields, redirect_url, honeypot, active, create_deal, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      formId,
      workspaceId,
      input.name,
      input.slug,
      JSON.stringify(input.fields ?? []),
      input.redirectUrl ?? null,
      input.honeypot ?? 'company_website',
      input.active === false ? 0 : 1,
      (json.body as { createDeal?: unknown })?.createDeal === true ? 1 : 0,
      t,
      t,
    )
    .run()

  const items = await withCounts(db, workspaceId)
  return privateJson(c, { form: items.find((form) => form.id === formId) ?? null }, 201)
})

leadForms.patch('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const formId = c.req.param('id')
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseLeadForm(json.body, 'update')
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const input = parsed.value

  const existing = await db
    .prepare(`SELECT ${FORM_COLUMNS} FROM lead_forms WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, formId)
    .first<FormRow>()
  if (!existing) return fail(c, 'not_found', 'That form does not exist.', 404)

  if (input.slug && input.slug !== existing.slug) {
    // tenant-global: same global-uniqueness rule as create; only the slug is read.
    const clash = await db.prepare(`SELECT 1 AS ok FROM lead_forms WHERE slug = ?`).bind(input.slug).first<{ ok: number }>()
    if (clash) return fail(c, 'validation_error', 'That form address is taken.', 400, { slug: 'Already used.' })
  }
  const createDeal = json.body && typeof json.body === 'object' && 'createDeal' in (json.body as object)
    ? (json.body as { createDeal?: unknown }).createDeal === true
    : Number(existing.create_deal) === 1

  await db
    .prepare(
      `UPDATE lead_forms SET name = ?, slug = ?, fields = ?, redirect_url = ?, honeypot = ?, active = ?, create_deal = ?, updated_at = ?
       WHERE workspace_id = ? AND id = ?`,
    )
    .bind(
      input.name ?? existing.name,
      input.slug ?? existing.slug,
      JSON.stringify(input.fields ?? parseFields(existing.fields)),
      input.redirectUrl === undefined ? existing.redirect_url : input.redirectUrl,
      input.honeypot ?? existing.honeypot,
      (input.active ?? Number(existing.active) === 1) ? 1 : 0,
      createDeal ? 1 : 0,
      now(),
      workspaceId,
      formId,
    )
    .run()

  const items = await withCounts(db, workspaceId)
  return privateJson(c, { form: items.find((form) => form.id === formId) ?? null })
})

leadForms.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const formId = c.req.param('id')
  const existing = await db.prepare(`SELECT id FROM lead_forms WHERE workspace_id = ? AND id = ?`).bind(workspaceId, formId).first<{ id: string }>()
  if (!existing) return fail(c, 'not_found', 'That form does not exist.', 404)
  await db.batch([
    db.prepare(`DELETE FROM lead_form_submissions WHERE workspace_id = ? AND form_id = ?`).bind(workspaceId, formId),
    db.prepare(`DELETE FROM lead_forms WHERE workspace_id = ? AND id = ?`).bind(workspaceId, formId),
  ])
  return privateJson(c, { ok: true })
})

/** Submissions for the form, with the contact each one created. */
leadForms.get('/:id/submissions', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const formId = c.req.param('id')
  const form = await db.prepare(`SELECT id FROM lead_forms WHERE workspace_id = ? AND id = ?`).bind(workspaceId, formId).first<{ id: string }>()
  if (!form) return fail(c, 'not_found', 'That form does not exist.', 404)
  const rows = await db
    .prepare(
      `SELECT s.id, s.form_id, s.contact_id, s.deal_id, s.payload, s.created_at,
              CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name
       FROM lead_form_submissions s
       LEFT JOIN contacts ct ON ct.id = s.contact_id AND ct.workspace_id = s.workspace_id
       WHERE s.workspace_id = ? AND s.form_id = ?
       ORDER BY s.created_at DESC LIMIT 200`,
    )
    .bind(workspaceId, formId)
    .all<{ id: string; form_id: string; contact_id: string | null; deal_id: string | null; payload: string; created_at: number; contact_name: string | null }>()
  return privateJson(c, {
    items: rows.results.map((row) => ({
      id: row.id,
      formId: row.form_id,
      contactId: row.contact_id,
      contactName: row.contact_name,
      dealId: row.deal_id,
      payload: JSON.parse(row.payload || '{}') as Record<string, string>,
      createdAt: Number(row.created_at),
    })),
  })
})
