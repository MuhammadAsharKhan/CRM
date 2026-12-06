#!/usr/bin/env node
/**
 * Verification for the multi-user migration (docs/multiuser-design.md §10).
 *
 *   node scripts/verify-workspace-migration.mjs snapshot [--out backups/x.json]
 *   node scripts/verify-workspace-migration.mjs verify --baseline backups/x.json [--r2-list backups/r2.txt]
 *   node scripts/verify-workspace-migration.mjs backfill      # re-run the idempotent backfill
 *
 * `snapshot` reads the pre-migration shape (owner_sub only). `verify` reads the
 * post-migration shape (workspace_id) and compares, per workspace, every count
 * and dashboard total against the baseline. Any mismatch, NULL workspace_id,
 * cross-workspace link or missing owner membership fails the command.
 *
 * Each check is one SQL statement (subselects) and one wrangler call, so a full
 * run stays cheap enough to do before every staged migration.
 *
 * Pass --persist-to <dir> for an isolated local state directory and
 * --report-dir <dir> to keep reports out of docs/reports/verification (tests).
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const args = process.argv.slice(2)
const mode = args[0]
const flag = (name) => {
  const index = args.indexOf(name)
  return index > -1 ? args[index + 1] : null
}
const remote = args.includes('--remote')
const target = remote ? '--remote' : '--local'
const persistTo = flag('--persist-to')
const reportDir = flag('--report-dir') ?? join('docs', 'reports', 'verification')
const resolvePath = (path) => (isAbsolute(path) ? path : join(root, path))

function query(sql) {
  const result = spawnSync(
    process.execPath,
    [wrangler, 'd1', 'execute', 'crm', target, ...(persistTo ? ['--persist-to', persistTo] : []), '--json', '--command', sql],
    { cwd: root, encoding: 'utf8' },
  )
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) throw new Error(`query failed: ${sql.slice(0, 80)}\n${output.slice(0, 800)}`)
  const start = output.indexOf('[')
  if (start === -1) throw new Error(`no JSON: ${output.slice(0, 400)}`)
  return JSON.parse(output.slice(start))[0].results ?? []
}

const endOfToday = new Date().setHours(23, 59, 59, 999)
const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime()
const num = (value) => Number(value ?? 0)
const quote = (value) => `'${String(value).replace(/'/g, "''")}'`

const TABLES = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files']
const METRIC_KEYS = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files', 'pipeline', 'openDeals', 'wonThisMonth', 'tasksDue']

/** Every per-workspace metric in one statement. */
function metrics(column, key) {
  const where = `${column} = ${quote(key)}`
  const row =
    query(`
      SELECT
        (SELECT COUNT(*) FROM companies WHERE ${where}) AS companies,
        (SELECT COUNT(*) FROM contacts WHERE ${where}) AS contacts,
        (SELECT COUNT(*) FROM deals WHERE ${where}) AS deals,
        (SELECT COUNT(*) FROM activities WHERE ${where}) AS activities,
        (SELECT COUNT(*) FROM tasks WHERE ${where}) AS tasks,
        (SELECT COUNT(*) FROM files WHERE ${where}) AS files,
        (SELECT COALESCE(SUM(value), 0) FROM deals WHERE ${where} AND stage NOT IN ('won','lost')) AS pipeline,
        (SELECT COUNT(*) FROM deals WHERE ${where} AND stage NOT IN ('won','lost')) AS open_deals,
        (SELECT COALESCE(SUM(value), 0) FROM deals WHERE ${where} AND stage = 'won' AND updated_at >= ${monthStart}) AS won_month,
        (SELECT COUNT(*) FROM tasks WHERE ${where} AND done_at IS NULL AND due_at IS NOT NULL AND due_at <= ${endOfToday}) AS tasks_due
    `)[0] ?? {}
  return {
    companies: num(row.companies),
    contacts: num(row.contacts),
    deals: num(row.deals),
    activities: num(row.activities),
    tasks: num(row.tasks),
    files: num(row.files),
    pipeline: num(row.pipeline),
    openDeals: num(row.open_deals),
    wonThisMonth: num(row.won_month),
    tasksDue: num(row.tasks_due),
  }
}

function snapshot(outPath) {
  // 0001–0007 store the tenancy key as owner_sub; 0008 replaces it with
  // workspace_id, so the snapshot keys by the workspace's legacy owner either way.
  const legacyShape = hasColumn('companies', 'owner_sub')
  const owners = legacyShape
    ? query('SELECT owner_sub, name FROM workspaces ORDER BY owner_sub')
    : query('SELECT id, legacy_owner, name FROM workspaces ORDER BY legacy_owner')
  const data = { createdAt: new Date().toISOString(), shape: legacyShape ? 'owner_sub' : 'workspace_id', totals: {}, workspaces: {} }
  for (const owner of owners) {
    const key = legacyShape ? owner.owner_sub : owner.legacy_owner
    data.workspaces[key] = legacyShape
      ? { name: owner.name, ...metrics('owner_sub', owner.owner_sub) }
      : { name: owner.name, ...metrics('workspace_id', owner.id) }
  }
  const row = query(`SELECT ${TABLES.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(', ')}`)[0] ?? {}
  for (const table of TABLES) data.totals[table] = num(row[table])

  const path = outPath ?? join('backups', `verify-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  mkdirSync(dirname(resolvePath(path)), { recursive: true })
  writeFileSync(resolvePath(path), `${JSON.stringify(data, null, 2)}\n`)
  console.log(`✔ snapshot written to ${path}`)
  for (const [owner, values] of Object.entries(data.workspaces)) {
    console.log(`  ${owner}: companies=${values.companies} contacts=${values.contacts} deals=${values.deals} activities=${values.activities} tasks=${values.tasks} files=${values.files} pipeline=${values.pipeline}`)
  }
  return data
}

/** True when a table still has a column (used to tell the two schema shapes apart). */
function hasColumn(table, column) {
  return num(query(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE name = '${column}'`)[0]?.n) > 0
}

function backfill() {
  if (!hasColumn('companies', 'owner_sub')) {
    console.log('✔ nothing to backfill: migration 0008 removed owner_sub and made workspace_id NOT NULL')
    return
  }
  for (const table of ['companies', 'contacts', 'deals', 'tasks', 'activities', 'files']) {
    query(
      `UPDATE ${table} SET workspace_id = (SELECT id FROM workspace_records WHERE legacy_owner_sub = ${table}.owner_sub) WHERE workspace_id IS NULL`,
    )
  }
  for (const table of ['companies', 'contacts', 'deals', 'tasks']) {
    query(`UPDATE ${table} SET created_by = owner_sub, updated_by = owner_sub WHERE created_by IS NULL`)
  }
  query('UPDATE activities SET actor_id = owner_sub WHERE actor_id IS NULL')
  query('UPDATE files SET uploaded_by = owner_sub WHERE uploaded_by IS NULL')
  console.log('✔ backfill re-applied to rows that appeared after the migration')
}

function verify(baselinePath, r2ListPath) {
  const baseline = JSON.parse(readFileSync(resolvePath(baselinePath), 'utf8'))
  const results = []
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  }

  // 1. Workspace mapping
  const workspaces = query('SELECT id, name, legacy_owner FROM workspaces ORDER BY legacy_owner')
  check(
    'every legacy owner has exactly one workspace',
    workspaces.length === Object.keys(baseline.workspaces).length,
    `${workspaces.length} workspace(s) vs ${Object.keys(baseline.workspaces).length} owner(s)`,
  )

  // 2. Per-workspace counts and dashboard totals
  for (const workspace of workspaces) {
    const before = baseline.workspaces[workspace.legacy_owner] ?? {}
    const after = metrics('workspace_id', workspace.id)
    const mismatches = METRIC_KEYS.filter((key) => num(before[key]) !== num(after[key]))
    check(
      `workspace ${workspace.id} matches baseline`,
      mismatches.length === 0,
      mismatches.length ? mismatches.map((key) => `${key}: ${before[key]}→${after[key]}`).join(', ') : 'all 10 metrics equal',
    )
  }

  // 3. No orphaned tenancy keys
  const nulls = query(`SELECT ${TABLES.map((table) => `(SELECT COUNT(*) FROM ${table} WHERE workspace_id IS NULL) AS ${table}`).join(', ')}`)[0] ?? {}
  for (const table of TABLES) {
    check(`${table}: no NULL workspace_id`, num(nulls[table]) === 0, `${num(nulls[table])} orphan(s)`)
  }

  // 4. Relationship integrity across workspaces
  const integrity = {
    'deals → company': `SELECT COUNT(*) AS n FROM deals d JOIN companies c ON c.id = d.company_id WHERE c.workspace_id IS NOT d.workspace_id`,
    'deals → contact': `SELECT COUNT(*) AS n FROM deals d JOIN contacts c ON c.id = d.contact_id WHERE c.workspace_id IS NOT d.workspace_id`,
    'tasks → contact': `SELECT COUNT(*) AS n FROM tasks t JOIN contacts c ON c.id = t.contact_id WHERE c.workspace_id IS NOT t.workspace_id`,
    'tasks → deal': `SELECT COUNT(*) AS n FROM tasks t JOIN deals d ON d.id = t.deal_id WHERE d.workspace_id IS NOT t.workspace_id`,
    'files → contact': `SELECT COUNT(*) AS n FROM files f JOIN contacts c ON c.id = f.contact_id WHERE c.workspace_id IS NOT f.workspace_id`,
    'files → deal': `SELECT COUNT(*) AS n FROM files f JOIN deals d ON d.id = f.deal_id WHERE d.workspace_id IS NOT f.workspace_id`,
    'activities → contact': `SELECT COUNT(*) AS n FROM activities a JOIN contacts c ON c.id = a.contact_id WHERE c.workspace_id IS NOT a.workspace_id`,
    'activities → deal': `SELECT COUNT(*) AS n FROM activities a JOIN deals d ON d.id = a.deal_id WHERE d.workspace_id IS NOT a.workspace_id`,
  }
  const labels = Object.keys(integrity)
  const broken =
    query(`SELECT ${labels.map((label, index) => `(${integrity[label]}) AS c${index}`).join(', ')}`)[0] ?? {}
  labels.forEach((label, index) => {
    const count = num(broken[`c${index}`])
    check(`${label} stays inside one workspace`, count === 0, `${count} cross-workspace link(s)`)
  })

  // 5. Membership sanity
  const membership =
    query(`
      SELECT
        (SELECT COUNT(*) FROM workspaces w
          WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND m.role = 'owner')) AS no_owner,
        (SELECT COUNT(*) FROM memberships m
          WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id)) AS dangling,
        (SELECT COUNT(*) FROM memberships m JOIN users u ON u.id = m.user_id
          WHERE u.status = 'deactivated' AND m.status = 'active') AS inactive
    `)[0] ?? {}
  check('every workspace has an owner', num(membership.no_owner) === 0, `${num(membership.no_owner)} without one`)
  check('every membership points at a user', num(membership.dangling) === 0, `${num(membership.dangling)} dangling`)
  check('no active membership for a deactivated user', num(membership.inactive) === 0, `${num(membership.inactive)}`)

  // 6. Totals
  const totals = query(`SELECT ${TABLES.map((table) => `(SELECT COUNT(*) FROM ${table}) AS ${table}`).join(', ')}`)[0] ?? {}
  for (const table of TABLES) {
    const after = num(totals[table])
    check(`${table}: total row count unchanged`, after === num(baseline.totals[table]), `${baseline.totals[table]} → ${after}`)
  }

  // 7. Files (optional R2 listing)
  if (r2ListPath) {
    const listing = readFileSync(resolvePath(r2ListPath), 'utf8')
    const keys = [...listing.matchAll(/"key"\s*:\s*"([^"]+)"/g)].map((match) => match[1])
    const rows = query('SELECT key FROM files').map((row) => row.key)
    const missing = rows.filter((key) => !keys.includes(key))
    check('every files row has an R2 object', missing.length === 0, `${missing.length} missing of ${rows.length}`)
  } else {
    console.log('SKIP  R2 object comparison (no --r2-list given)')
  }

  const failed = results.filter((result) => !result.ok)
  const stamp = new Date().toISOString()
  const directory = resolvePath(reportDir)
  mkdirSync(directory, { recursive: true })
  const reportPath = join(directory, `${stamp.replace(/[:.]/g, '-')}-workspace-migration.md`)
  const lines = [
    '# Workspace migration verification',
    '',
    `Run: ${stamp} · baseline: ${baselinePath} · mode: ${remote ? 'remote' : 'local'}`,
    '',
    `**${results.length - failed.length}/${results.length} checks passed.**`,
    '',
    '| Check | Result | Detail |',
    '| --- | --- | --- |',
    ...results.map((result) => `| ${result.name} | ${result.ok ? 'PASS' : 'FAIL'} | ${result.detail.replace(/\|/g, '\\|')} |`),
    '',
    '## Baseline',
    '',
    '```json',
    JSON.stringify(baseline.workspaces, null, 2),
    '```',
    '',
  ]
  writeFileSync(reportPath, lines.join('\n'))
  writeFileSync(reportPath.replace(/\.md$/, '.json'), `${JSON.stringify({ stamp, passed: failed.length === 0, results }, null, 2)}\n`)
  console.log(`${failed.length ? '✖' : '✔'} ${results.length - failed.length}/${results.length} checks passed → ${reportPath}`)
  if (failed.length) process.exitCode = 1
}

if (mode === 'snapshot') snapshot(flag('--out'))
else if (mode === 'verify') {
  const baseline = flag('--baseline')
  if (!baseline) {
    console.error('verify needs --baseline <snapshot.json>')
    process.exit(2)
  }
  verify(baseline, flag('--r2-list'))
} else if (mode === 'backfill') backfill()
else {
  console.error('usage: snapshot [--out file] | verify --baseline file [--r2-list file] | backfill')
  process.exit(2)
}
