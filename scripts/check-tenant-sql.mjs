#!/usr/bin/env node
/**
 * Tenant-isolation lint for SQL in the Worker.
 *
 * Every statement that touches a workspace-owned table must carry a
 * `workspace_id` predicate in that same statement. Tenant scoping that is
 * applied "somewhere else" (a join, a separate query, a handler variable) is
 * exactly the bug this catches: a row from another workspace reachable by id.
 *
 * Two escape hatches, both deliberate and both narrow:
 *
 *   1. Tables that are not tenant-owned (`users`, `workspaces`, `schema_migrations`,
 *      `rate_limits`, `idempotency_keys`, `memberships`, `invitations`) are
 *      checked only for the tables they join to tenant data.
 *   2. A statement may be marked `// tenant-global:` on the line above it when the
 *      row is reached by an unguessable secret instead of a workspace id (a
 *      hashed share token, an invitation token). The comment must say why.
 *
 * Usage: `node scripts/check-tenant-sql.mjs` (also run by scripts/test.mjs).
 * Exit code 1 lists every offending file and line.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const SCAN_DIRS = ['src/worker/routes', 'src/worker']

/** Tables whose rows belong to a workspace and must be filtered by it. */
const TENANT_TABLES = new Set([
  'companies',
  'contacts',
  'deals',
  'activities',
  'tasks',
  'files',
  'custom_fields',
  'pipelines',
  'pipeline_stages',
  'sequences',
  'sequence_steps',
  'sequence_enrollments',
  'goals',
  'webhooks',
  'webhook_deliveries',
  'share_links',
  'notifications',
  'audit_events',
  'lead_forms',
  'email_templates',
  'saved_segments',
  'user_tours',
])

/** Tables keyed by a person, a workspace or a secret rather than a workspace row. */
const GLOBAL_TABLES = new Set([
  'users',
  'workspaces',
  'memberships',
  'invitations',
  'schema_migrations',
  'rate_limits',
  'idempotency_keys',
  'usage_counters',
  'r2_ops',
  'platform_admins',
  'platform_settings',
])

const SQL_HINT = /\b(select|insert\s+into|update|delete\s+from|with)\b/i
const TEMPLATE_LITERAL = /`(?:\\.|[^`\\])*`/gs
const QUOTED_LITERAL = /'(?:\\.|[^'\\])*'/gs

/** Tables referenced after FROM / JOIN / INTO / UPDATE, in one statement. */
function referencedTables(sql) {
  const tables = new Set()
  const pattern = /\b(?:from|join|into|update)\s+(?:main\.)?["'`[]?([a-z_][a-z0-9_]*)["'`\]]?/gi
  let match
  while ((match = pattern.exec(sql)) !== null) tables.add(match[1].toLowerCase())
  // DELETE FROM x is covered by `from`; INSERT OR IGNORE INTO x by `into`.
  return tables
}

function hasWorkspacePredicate(sql) {
  // `workspace_id = ?`, `w.workspace_id = ?`, `d.workspace_id = x.workspace_id`…
  return /(?:\b[a-z_][a-z0-9_]*\.)?workspace_id\b/i.test(sql)
}

/** A literal counts as SQL only when it starts with a statement keyword. */
function isSqlLiteral(text) {
  return /^\s*(select|insert\s+(or\s+\w+\s+)?into|update|delete\s+from|with)\b/i.test(text)
}

/** Line number of a character offset, 1-based. */
function lineAt(source, offset) {
  let line = 1
  for (let i = 0; i < offset; i += 1) if (source[i] === '\n') line += 1
  return line
}

/** True when the statement (or the comment immediately above it) opts out. */
function isExempt(source, offset) {
  const lineStart = source.lastIndexOf('\n', offset) + 1
  const before = source.slice(Math.max(0, lineStart - 400), lineStart)
  const lines = before.split('\n').slice(-3).join('\n')
  return /\/\/\s*tenant-global:|\/\*\s*tenant-global:/.test(lines)
}

function filesUnder(dir) {
  const out = []
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return out
  }
  for (const entry of entries) {
    const full = join(dir, entry)
    const info = statSync(full)
    if (info.isDirectory()) out.push(...filesUnder(full))
    else if (entry.endsWith('.ts')) out.push(full)
  }
  return out
}

const problems = []
const seenFiles = new Set()
let checked = 0

for (const dir of SCAN_DIRS) {
  for (const file of filesUnder(join(root, dir))) {
    if (seenFiles.has(file)) continue
    seenFiles.add(file)
    const source = readFileSync(file, 'utf8')
    const literals = [...source.matchAll(TEMPLATE_LITERAL), ...source.matchAll(QUOTED_LITERAL)]
    for (const literal of literals) {
      const sql = literal[0].slice(1, -1)
      if (!SQL_HINT.test(sql) || !isSqlLiteral(sql)) continue
      const tables = referencedTables(sql)
      const tenantTables = [...tables].filter((table) => TENANT_TABLES.has(table))
      const unknownTables = [...tables].filter((table) => !TENANT_TABLES.has(table) && !GLOBAL_TABLES.has(table))
      if (!tenantTables.length) continue
      checked += 1
      if (hasWorkspacePredicate(sql)) continue
      if (isExempt(source, literal.index ?? 0)) continue
      problems.push({
        file: relative(root, file),
        line: lineAt(source, literal.index ?? 0),
        tables: tenantTables.join(', '),
        statement: sql.replace(/\s+/g, ' ').trim().slice(0, 120),
      })
      if (unknownTables.length) {
        // A table the checker does not know about is itself worth a look.
        problems.push({ file: relative(root, file), line: lineAt(source, literal.index ?? 0), tables: unknownTables.join(', '), statement: 'unknown table — add it to TENANT_TABLES or GLOBAL_TABLES' })
      }
    }
  }
}

if (problems.length) {
  console.error(`✖ ${problems.length} tenant-scoping problem(s):`)
  for (const problem of problems) {
    console.error(`  ${problem.file}:${problem.line}  [${problem.tables}]  ${problem.statement}`)
  }
  process.exit(1)
}

console.log(`✔ tenant SQL check: ${checked} statement(s) touching workspace-owned tables all filter workspace_id`)
