import { Hono } from 'hono'

import { privateJson } from '../auth'
import { customFieldDefinitions } from '../custom-fields'
import { hueFor, id, now } from '../db'
import type { AppContext } from '../env'
import { fail } from '../http'
import { bumpUsage, FREE_LIMITS, platformStatus, planLimit, recordCount, serviceBusy } from '../limits'
import { forbidUnless } from '../permissions'
import { defaultPipelineId, stagesFor } from '../pipelines'
import { CsvError, guessMapping, parseCsv, toCsv } from '../../shared/csv'
import { formatCustomValue, parseCustomData } from '../../shared/custom'
import { parseCompany, parseContact, parseDeal } from '../../shared/schemas'

/**
 * CSV import and export.
 *
 * Import is stateless and two-step: the same file is posted once for a preview
 * (first rows + guessed mapping) and again with `commit=1` and the mapping. That
 * keeps the server free of half-finished uploads while still letting the wizard
 * show what will happen before it happens.
 */

const MAX_BYTES = 2 * 1024 * 1024
/**
 * A memory guard only: the 2 MB upload bound is the real ceiling. Parsing past the
 * product cap lets the refusal report the actual row count as `plan_limit`
 * instead of a generic "too many rows" validation error.
 */
const MAX_ROWS = 50_000
/** D1 counts every INSERT; 50 rows per batch keeps a big import inside the budget. */
const BATCH_SIZE = 50

type Entity = 'contacts' | 'companies' | 'deals'

const ENTITIES: Record<Entity, { targets: { key: string; label: string }[] }> = {
  contacts: {
    targets: [
      { key: 'firstName', label: 'First name' },
      { key: 'lastName', label: 'Last name' },
      { key: 'email', label: 'Email' },
      { key: 'phone', label: 'Phone' },
      { key: 'title', label: 'Title' },
      { key: 'status', label: 'Status' },
      { key: 'companyName', label: 'Company' },
    ],
  },
  companies: {
    targets: [
      { key: 'name', label: 'Name' },
      { key: 'domain', label: 'Website' },
      { key: 'industry', label: 'Industry' },
      { key: 'size', label: 'Size' },
      { key: 'location', label: 'Location' },
    ],
  },
  deals: {
    targets: [
      { key: 'title', label: 'Title' },
      { key: 'value', label: 'Value' },
      { key: 'stage', label: 'Stage' },
      { key: 'closeDate', label: 'Expected close' },
    ],
  },
}

const isEntity = (value: string): value is Entity => value in ENTITIES

function parseMapping(raw: unknown, header: string[]): Record<string, string> {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return {}
    const out: Record<string, string> = {}
    for (const column of header) {
      const target = (parsed as Record<string, unknown>)[column]
      if (typeof target === 'string' && target) out[column] = target
    }
    return out
  } catch {
    return {}
  }
}

export const data = new Hono<AppContext>()

data.post('/import/:entity', async (c) => {
  const entity = c.req.param('entity')
  if (!isEntity(entity)) return fail(c, 'not_found', 'Unknown record type.', 404)
  const denied = forbidUnless(c, 'create')
  if (denied) return denied

  const contentType = c.req.header('content-type') ?? ''
  if (!contentType.includes('multipart/form-data')) {
    return fail(c, 'validation_error', 'Send the CSV as multipart/form-data.', 400)
  }

  let file: File | null = null
  let mappingRaw: unknown
  let commit = false
  try {
    const form = await c.req.formData()
    const candidate = form.get('file')
    file = candidate instanceof File ? candidate : null
    mappingRaw = form.get('mapping') ?? undefined
    commit = form.get('commit') === '1'
  } catch {
    return fail(c, 'validation_error', 'The upload could not be read.', 400)
  }
  if (!file) return fail(c, 'validation_error', 'Attach a CSV file.', 400)
  if (file.size > MAX_BYTES) return fail(c, 'payload_too_large', 'That file is larger than 2 MB.', 413)

  let parsed
  try {
    parsed = parseCsv(await file.text(), { maxRows: MAX_ROWS })
  } catch (error) {
    const message = error instanceof CsvError ? error.message : 'That file could not be read as CSV.'
    return fail(c, 'validation_error', message, 400, { file: message })
  }

  if (!parsed.header.some((column) => column.trim()) || !parsed.rows.length) {
    return fail(c, 'validation_error', 'That file has no column names or no rows.', 400, { file: 'Add a header row and at least one row.' })
  }
  if (parsed.rows.length > FREE_LIMITS.importRows) {
    return planLimit(c, {
      metric: 'import_rows',
      limit: FREE_LIMITS.importRows,
      used: parsed.rows.length,
      message: `An import is limited to ${FREE_LIMITS.importRows.toLocaleString('en-US')} rows on the free plan. Split the file and import the rest after.`,
    })
  }

  const mapping = Object.keys(parseMapping(mappingRaw, parsed.header)).length
    ? parseMapping(mappingRaw, parsed.header)
    : guessMapping(parsed.header, ENTITIES[entity].targets.map((t) => t.key))
  const mapped = parsed.rows.map((cells) => {
    const record: Record<string, string> = {}
    parsed.header.forEach((column, index) => {
      const target = mapping[column]
      if (target && cells[index]) record[target] = cells[index]
    })
    return record
  })

  if (!commit) {
    return privateJson(c, {
      columns: parsed.header,
      mapping,
      targets: ENTITIES[entity].targets,
      rows: mapped.slice(0, 10),
      total: mapped.length,
      ragged: parsed.ragged,
    })
  }

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId

  // Importing is expensive; the kill switch comes first, then the record cap.
  const platform = await platformStatus(db)
  if (platform.degraded) return serviceBusy(c, platform)
  const records = await recordCount(db, workspaceId)
  if (records + mapped.length > FREE_LIMITS.records) {
    return planLimit(c, {
      metric: 'records',
      limit: FREE_LIMITS.records,
      used: records,
      message: `This import would pass the ${FREE_LIMITS.records.toLocaleString('en-US')}-record free-plan limit (${records.toLocaleString('en-US')} used). Import fewer rows or remove unused records.`,
    })
  }

  const companies = new Map<string, string>()
  if (entity === 'contacts') {
    const rows = await db.prepare(`SELECT id, lower(name) AS name FROM companies WHERE workspace_id = ? AND deleted_at IS NULL`).bind(workspaceId).all<{ id: string; name: string }>()
    for (const row of rows.results) companies.set(row.name, row.id)
  }
  // Resolved once: an import may add thousands of deals.
  const dealPipelineId = entity === 'deals' ? await defaultPipelineId(db, workspaceId) : ''
  const stages = entity === 'deals' ? await stagesFor(db, dealPipelineId) : []

  const errors: { row: number; message: string }[] = []
  let created = 0
  let skipped = 0

  for (let offset = 0; offset < mapped.length; offset += BATCH_SIZE) {
    const statements: D1PreparedStatement[] = []
    for (const [index, record] of mapped.slice(offset, offset + BATCH_SIZE).entries()) {
      const t = now()
      const rowId = id()
      const rowNumber = offset + index + 2 // header is row 1

      if (entity === 'contacts') {
        const companyId = record.companyName ? companies.get(record.companyName.toLowerCase()) ?? null : null
        const check = parseContact(
          {
            firstName: record.firstName ?? record.email ?? '',
            lastName: record.lastName ?? '',
            email: record.email ?? undefined,
            phone: record.phone ?? undefined,
            title: record.title ?? undefined,
            status: record.status ?? undefined,
            companyId,
          },
          'create',
        )
        if (!check.ok) {
          skipped++
          if (errors.length < 25) errors.push({ row: rowNumber, message: Object.values(check.fields)[0] ?? 'Invalid row.' })
          continue
        }
        const value = check.value
        statements.push(
          db
            .prepare(
              `INSERT INTO contacts (id, workspace_id, company_id, first_name, last_name, email, phone, title, status, hue, last_activity_at, created_by, updated_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              rowId,
              workspaceId,
              value.companyId ?? null,
              value.firstName ?? '',
              value.lastName ?? '',
              value.email ?? null,
              value.phone ?? null,
              value.title ?? null,
              value.status ?? 'lead',
              hueFor(`${value.firstName ?? ''}${value.lastName ?? ''}`),
              t,
              userId,
              userId,
              t,
              t,
            ),
        )
      } else if (entity === 'companies') {
        const check = parseCompany({ name: record.name ?? '', domain: record.domain, industry: record.industry, size: record.size, location: record.location }, 'create')
        if (!check.ok) {
          skipped++
          if (errors.length < 25) errors.push({ row: rowNumber, message: Object.values(check.fields)[0] ?? 'Invalid row.' })
          continue
        }
        const value = check.value
        statements.push(
          db
            .prepare(
              `INSERT INTO companies (id, workspace_id, name, domain, industry, size, location, hue, created_by, updated_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              rowId,
              workspaceId,
              value.name ?? '',
              value.domain ?? null,
              value.industry ?? null,
              value.size ?? 'Unknown',
              value.location ?? null,
              hueFor(value.name ?? ''),
              userId,
              userId,
              t,
              t,
            ),
        )
      } else {
        const stage =
          stages.find((s) => s.key === (record.stage ?? '').toLowerCase())?.key ??
          stages.find((s) => s.label.toLowerCase() === (record.stage ?? '').toLowerCase())?.key ??
          stages[0]?.key
        const check = parseDeal({ title: record.title ?? '', value: record.value, stage, closeDate: record.closeDate }, 'create')
        if (!check.ok) {
          skipped++
          if (errors.length < 25) errors.push({ row: rowNumber, message: Object.values(check.fields)[0] ?? 'Invalid row.' })
          continue
        }
        const value = check.value
        statements.push(
          db
            .prepare(
              `INSERT INTO deals (id, workspace_id, pipeline_id, title, value, stage, position, close_date, custom_data, created_by, updated_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?)`,
            )
            .bind(
              rowId,
              workspaceId,
              dealPipelineId,
              value.title ?? '',
              value.value ?? 0,
              value.stage ?? stages[0]?.key ?? 'lead',
              0,
              value.closeDate ?? null,
              userId,
              userId,
              t,
              t,
            ),
        )
      }

      created++
    }
    if (statements.length) await db.batch(statements)
  }

  // One statement per row was written, so the write meter follows the real work
  // rather than the single request the middleware counted.
  if (created) await bumpUsage(db, workspaceId, { writes: created })
  return privateJson(c, { created, skipped, errors, total: mapped.length })
})

/**
 * `GET /api/export/workspace.json` — the whole workspace as one document.
 *
 * Nothing is generated server-side: it is the caller's own rows, read through
 * the resolved workspace, so it works as a restore source without a second
 * format to keep in sync. Credential material (invitation and share-link token
 * hashes) is deliberately left out; the backup is data, not a key store.
 */
data.get('/export/workspace.json', async (c) => {
  const denied = forbidUnless(c, 'export')
  if (denied) return denied
  const db = c.get('db')
  const workspace = c.get('workspace')
  const workspaceId = workspace.id

  const tables = [
    'companies',
    'contacts',
    'deals',
    'tasks',
    'activities',
    'custom_fields',
    'pipelines',
    'pipeline_stages',
    'lead_forms',
    'lead_form_submissions',
    'sequences',
    'sequence_steps',
    'sequence_enrollments',
    'email_templates',
    'saved_segments',
    'goals',
    'webhooks',
  ]
  const rows = await db.batch(tables.map((table) => db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ?`).bind(workspaceId)))
  const [files, members] = await db.batch([
    db
      .prepare(
        `SELECT id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at FROM files WHERE workspace_id = ? ORDER BY created_at`,
      )
      .bind(workspaceId),
    db
      .prepare(
        `SELECT m.user_id, u.email, u.name, m.role, m.status, m.created_at
         FROM memberships m LEFT JOIN users u ON u.id = m.user_id
         WHERE m.workspace_id = ? ORDER BY m.created_at`,
      )
      .bind(workspaceId),
  ])

  const body = {
    format: 'trellis.workspace.backup',
    version: 1,
    exportedAt: new Date().toISOString(),
    workspace: { id: workspace.id, name: workspace.name, timezone: workspace.timezone, rotDays: workspace.rotDays },
    tables: Object.fromEntries(tables.map((table, index) => [table, rows[index].results])),
    files: files.results,
    members: members.results,
  }
  const stamp = new Date().toISOString().slice(0, 10)
  return new Response(JSON.stringify(body, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="workspace-${stamp}.json"`,
      'cache-control': 'private, no-store',
    },
  })
})

data.get('/export/:file', async (c) => {
  const denied = forbidUnless(c, 'export')
  if (denied) return denied
  const file = c.req.param('file')
  const entity = file.replace(/\.csv$/i, '') as Entity
  if (!file.toLowerCase().endsWith('.csv') || !isEntity(entity)) return fail(c, 'not_found', 'Unknown export.', 404)

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const definitions = await customFieldDefinitions(db, workspaceId, entity.slice(0, -1) as 'contact' | 'company' | 'deal')

  let header: string[] = []
  let rows: (string | number | boolean | null)[][] = []

  if (entity === 'contacts') {
    const result = await db
      .prepare(
        `SELECT c.first_name, c.last_name, c.email, c.phone, c.title, c.status, c.custom_data, co.name AS company_name
         FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.workspace_id = c.workspace_id
         WHERE c.workspace_id = ? AND c.deleted_at IS NULL ORDER BY c.last_activity_at DESC`,
      )
      .bind(workspaceId)
      .all<Record<string, unknown>>()
    header = ['First name', 'Last name', 'Email', 'Phone', 'Title', 'Status', 'Company', ...definitions.map((d) => d.label)]
    rows = result.results.map((row) => {
      const data = parseCustomData(row.custom_data)
      return [
        row.first_name as string,
        row.last_name as string,
        (row.email as string) ?? '',
        (row.phone as string) ?? '',
        (row.title as string) ?? '',
        row.status as string,
        (row.company_name as string) ?? '',
        ...definitions.map((d) => formatCustomValue(data[d.key] ?? null)),
      ]
    })
  } else if (entity === 'companies') {
    const result = await db
      .prepare(`SELECT name, domain, industry, size, location, custom_data FROM companies WHERE workspace_id = ? AND deleted_at IS NULL ORDER BY name`)
      .bind(workspaceId)
      .all<Record<string, unknown>>()
    header = ['Name', 'Website', 'Industry', 'Size', 'Location', ...definitions.map((d) => d.label)]
    rows = result.results.map((row) => {
      const data = parseCustomData(row.custom_data)
      return [
        row.name as string,
        (row.domain as string) ?? '',
        (row.industry as string) ?? '',
        (row.size as string) ?? '',
        (row.location as string) ?? '',
        ...definitions.map((d) => formatCustomValue(data[d.key] ?? null)),
      ]
    })
  } else {
    const result = await db
      .prepare(
        `SELECT d.title, d.value, d.stage, d.close_date, d.custom_data FROM deals d WHERE d.workspace_id = ? AND d.deleted_at IS NULL ORDER BY d.updated_at DESC`,
      )
      .bind(workspaceId)
      .all<Record<string, unknown>>()
    header = ['Title', 'Value', 'Stage', 'Expected close', ...definitions.map((d) => d.label)]
    rows = result.results.map((row) => {
      const data = parseCustomData(row.custom_data)
      return [
        row.title as string,
        Number(row.value),
        row.stage as string,
        (row.close_date as string) ?? '',
        ...definitions.map((d) => formatCustomValue(data[d.key] ?? null)),
      ]
    })
  }

  const body = toCsv(header, rows)
  return new Response(body, {
    headers: {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${entity}-${new Date().toISOString().slice(0, 10)}.csv"`,
      'cache-control': 'private, no-store',
    },
  })
})
