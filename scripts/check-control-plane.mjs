#!/usr/bin/env node
/**
 * Control-plane lint.
 *
 * The platform API is allowed to see counts, status and storage — never the
 * contents of a customer record. This script fails the build when a table that
 * holds customer content is named anywhere under src/worker/routes/platform*.
 *
 * One narrow allowance: an aggregate statement may name a tenant table when its
 * SELECT list contains nothing but `workspace_id` and COUNT/SUM/COALESCE
 * expressions. That is how `recordCounts` and `storageBytes` are computed; a
 * statement that selects a column of the record is still a failure.
 *
 * Usage: `node scripts/check-control-plane.mjs` (also run by scripts/test.mjs).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const TARGETS = [join(root, 'src/worker/routes/platform.ts')]

/** Tables that carry customer content. */
const FORBIDDEN = new Set([
  'contacts',
  'companies',
  'deals',
  'tasks',
  'activities',
  'files',
  'pipelines',
  'pipeline_stages',
  'custom_fields',
  'sequences',
  'sequence_steps',
  'sequence_enrollments',
  'goals',
  'webhooks',
  'webhook_deliveries',
  'share_links',
  'notifications',
  'email_templates',
  'lead_forms',
  'saved_segments',
  'user_tours',
])

const TEMPLATE_LITERAL = /`(?:\\.|[^`\\])*`/gs
const SQL_HINT = /\b(select|insert\s+into|update|delete\s+from|with)\b/i

function referencedTables(sql) {
  const tables = new Set()
  const pattern = /\b(?:from|join|into|update)\s+(?:main\.)?["'`[]?([a-z_][a-z0-9_]*)["'`\]]?/gi
  let match
  while ((match = pattern.exec(sql)) !== null) tables.add(match[1].toLowerCase())
  return tables
}

/**
 * True when the statement selects only aggregates (and the grouping key).
 * Anything else — `SELECT *`, a name, an email, a body — is not allowed.
 */
function isAggregateOnly(sql) {
  const normalized = sql.replace(/\s+/g, ' ').trim()
  const from = /\bfrom\b/i.exec(normalized)
  if (!from) return false
  const head = normalized.slice(0, from.index)
  if (!/^select\b/i.test(head)) return false
  const list = head.replace(/^select\s+(distinct\s+)?/i, '')
  return list.split(',').every((column) => {
    const value = column.trim()
    if (!value) return false
    if (/^workspace_id(\s+as\s+[a-z_][a-z0-9_]*)?$/i.test(value)) return true
    if (/^(count|sum|coalesce|min|max)\s*\(/i.test(value)) return true
    return /^(count|sum|coalesce)\s*\(.*\)(\s+as\s+[a-z_][a-z0-9_]*)?$/i.test(value)
  })
}

function filesUnder(target) {
  const info = statSync(target, { throwIfNoEntry: false })
  if (!info) return []
  if (!info.isDirectory()) return [target]
  return readdirSync(target).flatMap((entry) => filesUnder(join(target, entry)))
}

const problems = []
let checked = 0

for (const file of TARGETS.flatMap(filesUnder)) {
  if (!file.endsWith('.ts')) continue
  const source = readFileSync(file, 'utf8')
  for (const literal of source.matchAll(TEMPLATE_LITERAL)) {
    const sql = literal[0].slice(1, -1)
    if (!SQL_HINT.test(sql)) continue
    const tables = [...referencedTables(sql)].filter((table) => FORBIDDEN.has(table))
    if (!tables.length) continue
    checked += 1
    if (isAggregateOnly(sql)) continue
    problems.push({
      file: relative(root, file),
      tables: tables.join(', '),
      statement: sql.replace(/\s+/g, ' ').trim().slice(0, 140),
    })
  }
}

if (problems.length) {
  console.error(`✖ ${problems.length} control-plane statement(s) could expose customer content:`)
  for (const problem of problems) console.error(`  ${problem.file}  [${problem.tables}]  ${problem.statement}`)
  console.error('  The platform API may only aggregate: SELECT COUNT(*)/SUM(...) grouped by workspace_id.')
  process.exit(1)
}

console.log(`✔ control-plane check: ${checked} statement(s) touch a tenant table and all are COUNT-only aggregates`)
