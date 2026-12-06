import { Hono } from 'hono'

import { privateJson } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import type { Role } from '../../shared/types'

/**
 * Duplicate detection and merging.
 *
 * Detection is deliberately bounded: at most 500 rows are scanned per request,
 * so the pairwise comparison cannot become a slow query on a big workspace.
 * Matching is exact on email, normalised phone and domain, and similarity-based
 * on names (Levenshtein ratio ≥ 0.85).
 */

const SCAN_LIMIT = 500
const NAME_THRESHOLD = 0.85

/** Bounded Levenshtein: stops early once the edit distance is too large. */
function similarity(a: string, b: string): number {
  if (a === b) return 1
  const longest = Math.max(a.length, b.length)
  if (!longest) return 1
  if (Math.abs(a.length - b.length) / longest > 1 - NAME_THRESHOLD) return 0

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i)
  const maxDistance = Math.floor(longest * (1 - NAME_THRESHOLD))
  for (let i = 1; i <= a.length; i++) {
    const current = [i]
    let rowMin = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost)
      current[j] = value
      if (value < rowMin) rowMin = value
    }
    // Every later row costs at least this much, so give up when it is hopeless.
    if (rowMin > maxDistance) return 0
    previous = current
  }
  return 1 - previous[b.length] / longest
}

const normalisePhone = (phone: string | null) => (phone ? phone.replace(/\D/g, '') : '')
const normaliseName = (name: string) => name.toLowerCase().replace(/\s+/g, ' ').trim()

interface Candidate {
  id: string
  name: string
  email: string | null
  phone: string | null
  domain: string | null
  hue: number
}

export interface DuplicateCluster {
  /** Human label for the group, e.g. the shared email. */
  key: string
  reason: 'email' | 'phone' | 'domain' | 'name'
  records: Candidate[]
}

function clustersBy(
  records: Candidate[],
  reason: DuplicateCluster['reason'],
  keyOf: (record: Candidate) => string,
): DuplicateCluster[] {
  const groups = new Map<string, Candidate[]>()
  for (const record of records) {
    const key = keyOf(record)
    if (!key) continue
    const list = groups.get(key) ?? []
    list.push(record)
    groups.set(key, list)
  }
  return [...groups.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([key, list]) => ({ key, reason, records: list }))
}

/** Pairs whose names are close enough to be the same person or company. */
function nameClusters(records: Candidate[]): DuplicateCluster[] {
  const clusters: DuplicateCluster[] = []
  const paired = new Set<string>()
  for (let i = 0; i < records.length; i++) {
    for (let j = i + 1; j < records.length; j++) {
      const a = records[i]
      const b = records[j]
      const pairKey = [a.id, b.id].sort().join('|')
      if (paired.has(pairKey)) continue
      const nameA = normaliseName(a.name)
      const nameB = normaliseName(b.name)
      if (nameA.length < 3 || nameB.length < 3) continue
      if (similarity(nameA, nameB) >= NAME_THRESHOLD) {
        paired.add(pairKey)
        clusters.push({ key: a.name, reason: 'name', records: [a, b] })
      }
    }
  }
  return clusters
}

export const duplicates = new Hono<AppContext>()

duplicates.get('/duplicates', async (c) => {
  const entity = c.req.query('entity') === 'companies' ? 'companies' : 'contacts'
  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  const records: Candidate[] =
    entity === 'contacts'
      ? (
          await db
            .prepare(
              `SELECT id, first_name || ' ' || last_name AS name, email, phone, NULL AS domain, hue
               FROM contacts WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?`,
            )
            .bind(workspaceId, SCAN_LIMIT)
            .all<Candidate>()
        ).results
      : (
          await db
            .prepare(`SELECT id, name, NULL AS email, NULL AS phone, domain, hue FROM companies WHERE workspace_id = ? ORDER BY created_at DESC LIMIT ?`)
            .bind(workspaceId, SCAN_LIMIT)
            .all<Candidate>()
        ).results

  const clusters: DuplicateCluster[] = entity === 'contacts'
    ? [
        ...clustersBy(records, 'email', (r) => (r.email ? r.email.toLowerCase() : '')),
        ...clustersBy(records, 'phone', (r) => {
          const digits = normalisePhone(r.phone)
          return digits.length >= 7 ? digits : ''
        }),
        ...nameClusters(records),
      ]
    : [
        ...clustersBy(records, 'domain', (r) => (r.domain ? r.domain.toLowerCase().replace(/^www\./, '') : '')),
        ...nameClusters(records),
      ]

  return privateJson(c, { entity, scanned: records.length, clusters })
})

interface MergeRow {
  id: string
  created_by: string | null
  assignee_id: string | null
}

const TABLES = {
  contacts: 'contacts',
  companies: 'companies',
} as const

/** Owner/admin, or the person who created the record. Anything else is refused. */
function mayMerge(role: Role, userId: string, rows: MergeRow[]): boolean {
  if (role === 'owner' || role === 'admin') return true
  return rows.every((row) => row.created_by === userId)
}

/** Fills the primary's empty columns from the secondaries (first value wins). */
function fillBlanks(target: Record<string, unknown>, source: Record<string, unknown>, columns: string[]) {
  for (const column of columns) {
    if (target[column] === null || target[column] === undefined || target[column] === '') {
      if (source[column] !== null && source[column] !== undefined && source[column] !== '') target[column] = source[column]
    }
  }
}

duplicates.post('/merge', async (c) => {
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = (json.body ?? {}) as Record<string, unknown>
  const entity = body.entity === 'companies' ? 'companies' : body.entity === 'contacts' ? 'contacts' : null
  const primaryId = typeof body.primaryId === 'string' ? body.primaryId : ''
  const mergeIds = Array.isArray(body.mergeIds)
    ? [...new Set(body.mergeIds.filter((id): id is string => typeof id === 'string' && id !== primaryId))]
    : []

  if (!entity) return fail(c, 'validation_error', 'Choose contacts or companies.', 400, { entity: 'Unknown.' })
  if (!primaryId) return fail(c, 'validation_error', 'Choose the record to keep.', 400, { primaryId: 'Required.' })
  if (!mergeIds.length) return fail(c, 'validation_error', 'Choose at least one duplicate to merge.', 400, { mergeIds: 'Required.' })
  if (mergeIds.length > 20) return fail(c, 'validation_error', 'Merge at most 20 records at once.', 400, { mergeIds: 'Too many.' })

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const table = TABLES[entity]
  const placeholders = [primaryId, ...mergeIds].map(() => '?').join(', ')
  const rows = await db
    .prepare(`SELECT id, created_by, assignee_id FROM ${table} WHERE workspace_id = ? AND id IN (${placeholders})`)
    .bind(workspaceId, primaryId, ...mergeIds)
    .all<MergeRow>()

  const found = new Map(rows.results.map((row) => [row.id, row]))
  if (!found.has(primaryId) || mergeIds.some((id) => !found.has(id))) {
    // A missing id is either deleted or in another workspace; neither is mergeable.
    return fail(c, 'not_found', 'Those records are not all in this workspace.', 404)
  }
  if (!mayMerge(c.get('workspace').role, c.get('identity').userId, rows.results)) {
    return fail(c, 'forbidden', 'Only an owner, an admin or the record owner can merge these.', 403)
  }

  const t = now()
  const merge = [primaryId, ...mergeIds]
  const statements: D1PreparedStatement[] = []

  if (entity === 'contacts') {
    const primary = await db.prepare(`SELECT * FROM contacts WHERE workspace_id = ? AND id = ?`).bind(workspaceId, primaryId).first<Record<string, unknown>>()
    let filled = { ...(primary ?? {}) }
    for (const id of mergeIds) {
      const row = await db.prepare(`SELECT * FROM contacts WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id).first<Record<string, unknown>>()
      if (row) fillBlanks(filled, row, ['company_id', 'email', 'phone', 'title', 'assignee_id'])
    }
    statements.push(
      db
        .prepare(`UPDATE contacts SET company_id = ?, email = ?, phone = ?, title = ?, assignee_id = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
        .bind(filled.company_id ?? null, filled.email ?? null, filled.phone ?? null, filled.title ?? null, filled.assignee_id ?? null, t, workspaceId, primaryId),
    )
    for (const id of mergeIds) {
      statements.push(db.prepare(`UPDATE activities SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`).bind(primaryId, workspaceId, id))
      statements.push(db.prepare(`UPDATE deals SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`).bind(primaryId, workspaceId, id))
      statements.push(db.prepare(`UPDATE tasks SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`).bind(primaryId, workspaceId, id))
      statements.push(db.prepare(`UPDATE files SET contact_id = ? WHERE workspace_id = ? AND contact_id = ?`).bind(primaryId, workspaceId, id))
    }
  } else {
    const primary = await db.prepare(`SELECT * FROM companies WHERE workspace_id = ? AND id = ?`).bind(workspaceId, primaryId).first<Record<string, unknown>>()
    let filled = { ...(primary ?? {}) }
    for (const id of mergeIds) {
      const row = await db.prepare(`SELECT * FROM companies WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id).first<Record<string, unknown>>()
      if (row) fillBlanks(filled, row, ['domain', 'industry', 'size', 'location', 'assignee_id'])
    }
    statements.push(
      db
        .prepare(`UPDATE companies SET domain = ?, industry = ?, size = ?, location = ?, assignee_id = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
        .bind(filled.domain ?? null, filled.industry ?? null, filled.size ?? null, filled.location ?? null, filled.assignee_id ?? null, t, workspaceId, primaryId),
    )
    for (const id of mergeIds) {
      statements.push(db.prepare(`UPDATE contacts SET company_id = ? WHERE workspace_id = ? AND company_id = ?`).bind(primaryId, workspaceId, id))
      statements.push(db.prepare(`UPDATE deals SET company_id = ? WHERE workspace_id = ? AND company_id = ?`).bind(primaryId, workspaceId, id))
      statements.push(db.prepare(`UPDATE activities SET company_id = ? WHERE workspace_id = ? AND company_id = ?`).bind(primaryId, workspaceId, id))
    }
  }

  const secondaryList = mergeIds.map(() => '?').join(', ')
  statements.push(
    db.prepare(`DELETE FROM ${table} WHERE workspace_id = ? AND id IN (${secondaryList})`).bind(workspaceId, ...mergeIds),
  )

  await db.batch(statements)

  const merged = await db.prepare(`SELECT * FROM ${table} WHERE workspace_id = ? AND id = ?`).bind(workspaceId, primaryId).first<Record<string, unknown>>()
  return privateJson(c, { merged: merge.length, primaryId, record: merged ?? null })
})
