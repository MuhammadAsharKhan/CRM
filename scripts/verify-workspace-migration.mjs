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
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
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

function query(sql) {
  const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'crm', target, '--json', '--command', sql], {
    cwd: root,
    encoding: 'utf8',
  })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0) throw new Error(`query failed: ${sql.slice(0, 80)}\n${output.slice(0, 800)}`)
  const start = output.indexOf('[')
  if (start === -1) throw new Error(`no JSON: ${output.slice(0, 400)}`)
  return JSON.parse(output.slice(start))[0].results ?? []
}

const now = Date.now()
const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1).getTime()
const endOfToday = new Date().setHours(23, 59, 59, 999)
const num = (value) => Number(value ?? 0)

const TABLES = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files']

function metrics(column, key) {
  const where = `${column} = '${String(key).replace(/'/g, "''")}'`
  const deals = query(
    `SELECT COUNT(*) AS n,
            COALESCE(SUM(CASE WHEN stage NOT IN ('won','lost') THEN 1 ELSE 0 END), 0) AS open_deals,
            COALESCE(SUM(CASE WHEN stage NOT IN ('won','lost') THEN value ELSE 0 END), 0) AS pipeline,
            COALESCE(SUM(CASE WHEN stage = 'won' AND updated_at >= ${monthStart} THEN value ELSE 0 END), 0) AS won_month
     FROM deals WHERE ${where}`,
  )[0] ?? {}
  return {
    companies: num(query(`SELECT COUNT(*) AS n FROM companies WHERE ${where}`)[0]?.n),
    contacts: num(query(`SELECT COUNT(*) AS n FROM contacts WHERE ${where}`)[0]?.n),
    deals: num(deals.n),
    activities: num(query(`SELECT COUNT(*) AS n FROM activities WHERE ${where}`)[0]?.n),
    tasks: num(query(`SELECT COUNT(*) AS n FROM tasks WHERE ${where}`)[0]?.n),
    files: num(query(`SELECT COUNT(*) AS n FROM files WHERE ${where}`)[0]?.n),
    pipeline: num(deals.pipeline),
    openDeals: num(deals.open_deals),
    wonThisMonth: num(deals.won_month),
    tasksDue: num(
      query(`SELECT COUNT(*) AS n FROM tasks WHERE ${where} AND done_at IS NULL AND due_at IS NOT NULL AND due_at <= ${endOfToday}`)[0]?.n,
    ),
  }
}

function snapshot(outPath) {
  const owners = query('SELECT owner_sub, name FROM workspaces ORDER BY owner_sub')
  const data = { createdAt: new Date().toISOString(), shape: 'owner_sub', totals: {}, workspaces: {} }
  for (const table of TABLES) data.totals[table] = num(query(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n)
  for (const owner of owners) {
    data.workspaces[owner.owner_sub] = { name: owner.name, ...metrics('owner_sub', owner.owner_sub) }
  }
  const path = outPath ?? join('backups', `verify-snapshot-${new Date().toISOString().replace(/[:.]/g, '-')}.json`)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`)
  console.log(`✔ snapshot written to ${path}`)
  for (const [owner, values] of Object.entries(data.workspaces)) {
    console.log(`  ${owner}: companies=${values.companies} contacts=${values.contacts} deals=${values.deals} activities=${values.activities} tasks=${values.tasks} files=${values.files} pipeline=${values.pipeline}`)
  }
  return data
}

function backfill() {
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
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'))
  const results = []
  const check = (name, ok, detail = '') => {
    results.push({ name, ok, detail })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  }

  // 1. Workspace mapping
  const workspaces = query('SELECT id, name, legacy_owner_sub FROM workspace_records ORDER BY legacy_owner_sub')
  check(
    'every legacy owner has exactly one workspace',
    workspaces.length === Object.keys(baseline.workspaces).length,
    `${workspaces.length} workspace(s) vs ${Object.keys(baseline.workspaces).length} owner(s)`,
  )

  // 2. Per-workspace counts and dashboard totals
  for (const workspace of workspaces) {
    const before = baseline.workspaces[workspace.legacy_owner_sub] ?? {}
    const after = metrics('workspace_id', workspace.id)
    const keys = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files', 'pipeline', 'openDeals', 'wonThisMonth', 'tasksDue']
    const mismatches = keys.filter((key) => num(before[key]) !== num(after[key]))
    check(`workspace ${workspace.id} matches baseline`, mismatches.length === 0, mismatches.length ? mismatches.map((k) => `${k}: ${before[k]}→${after[k]}`).join(', ') : 'all 10 metrics equal')
  }

  // 3. No orphaned tenancy keys
  for (const table of TABLES) {
    const nulls = num(query(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id IS NULL`)[0]?.n)
    check(`${table}: no NULL workspace_id`, nulls === 0, `${nulls} orphan(s)`)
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
  for (const [label, sql] of Object.entries(integrity)) {
    const count = num(query(sql)[0]?.n)
    check(`${label} stays inside one workspace`, count === 0, `${count} cross-workspace link(s)`)
  }

  // 5. Membership sanity
  const noOwner = num(
    query(
      `SELECT COUNT(*) AS n FROM workspace_records w WHERE NOT EXISTS (SELECT 1 FROM memberships m WHERE m.workspace_id = w.id AND m.role = 'owner')`,
    )[0]?.n,
  )
  check('every workspace has an owner', noOwner === 0, `${noOwner} without one`)

  const missingUser = num(
    query(`SELECT COUNT(*) AS n FROM memberships m WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.id = m.user_id)`)[0]?.n,
  )
  check('every membership points at a user', missingUser === 0, `${missingUser} dangling`)

  const inactive = num(
    query(`SELECT COUNT(*) AS n FROM memberships m JOIN users u ON u.id = m.user_id WHERE u.status = 'deactivated' AND m.status = 'active'`)[0]?.n,
  )
  check('no active membership for a deactivated user', inactive === 0, `${inactive}`)

  // 6. Totals
  for (const table of TABLES) {
    const after = num(query(`SELECT COUNT(*) AS n FROM ${table}`)[0]?.n)
    check(`${table}: total row count unchanged`, after === num(baseline.totals[table]), `${baseline.totals[table]} → ${after}`)
  }

  // 7. Files (optional R2 listing)
  if (r2ListPath) {
    const listing = readFileSync(r2ListPath, 'utf8')
    const keys = [...listing.matchAll(/"key"\s*:\s*"([^"]+)"/g)].map((match) => match[1])
    const rows = query('SELECT key FROM files').map((row) => row.key)
    const missing = rows.filter((key) => !keys.includes(key))
    check('every files row has an R2 object', missing.length === 0, `${missing.length} missing of ${rows.length}`)
  } else {
    console.log('SKIP  R2 object comparison (no --r2-list given)')
  }

  const failed = results.filter((result) => !result.ok)
  const stamp = new Date().toISOString()
  const reportDir = join(root, 'docs', 'reports', 'verification')
  mkdirSync(reportDir, { recursive: true })
  const reportPath = join(reportDir, `${stamp.replace(/[:.]/g, '-')}-workspace-migration.md`)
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
  void now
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
