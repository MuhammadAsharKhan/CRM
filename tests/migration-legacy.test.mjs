// The staged upgrade, end to end: a database in the shape 0001–0007 leave
// behind (owner_sub keyed, two owners with linked records) is seeded,
// snapshotted, migrated to 0008 and verified — data intact, rekeyed to
// workspace_id, and no owner_sub left anywhere.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), 'crm-legacy-migration-'))
const persist = join(scratch, 'state')
const baseline = join(scratch, 'baseline.json')
const reports = join(scratch, 'reports')
const wranglerBin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
// The upgrade runs from 0007 to whatever the newest migration is, so the expected
// counts follow the migrations folder instead of being pinned to one release.
const MIGRATION_COUNT = readdirSync(join(root, 'migrations')).filter((file) => file.endsWith('.sql')).length

after(() => rmSync(scratch, { recursive: true, force: true }))

function run(args) {
  // No shell: the SQL argument contains spaces and quotes a shell would split.
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
}

const output = (result) => `${result.stdout ?? ''}${result.stderr ?? ''}`

function migrate(...extra) {
  return run(['scripts/migrate.mjs', '--persist-to', persist, ...extra])
}

function sql(command) {
  const result = run([wranglerBin, 'd1', 'execute', 'crm', '--local', '--persist-to', persist, '--json', '--command', command])
  const text = output(result)
  const start = text.indexOf('[')
  assert.notEqual(start, -1, `wrangler returned no JSON: ${text.slice(0, 400)}`)
  return JSON.parse(text.slice(start))[0].results
}

function verifier(...args) {
  return run(['scripts/verify-workspace-migration.mjs', ...args, '--persist-to', persist, '--report-dir', reports])
}

/** Two owners with linked records, exactly as the owner_sub-era build writes them. */
function seedLegacyData() {
  const now = Date.now()
  const rows = [
    `INSERT INTO workspaces (owner_sub, name, seeded_at, created_at) VALUES ('owner-a', 'Alpha Workspace', ${now}, ${now})`,
    `INSERT INTO workspaces (owner_sub, name, seeded_at, created_at) VALUES ('owner-b', 'Beta Workspace', ${now}, ${now})`,
    `INSERT INTO companies (id, owner_sub, name, hue, created_at, updated_at) VALUES ('a-co', 'owner-a', 'Alpha Co', 10, ${now}, ${now})`,
    `INSERT INTO companies (id, owner_sub, name, hue, created_at, updated_at) VALUES ('b-co', 'owner-b', 'Beta Co', 20, ${now}, ${now})`,
    `INSERT INTO contacts (id, owner_sub, company_id, first_name, last_name, email, status, hue, last_activity_at, created_at, updated_at)
       VALUES ('a-p1', 'owner-a', 'a-co', 'Ada', 'Alpha', 'ada@alpha.test', 'customer', 10, ${now}, ${now}, ${now})`,
    `INSERT INTO contacts (id, owner_sub, company_id, first_name, last_name, email, status, hue, last_activity_at, created_at, updated_at)
       VALUES ('b-p1', 'owner-b', 'b-co', 'Bob', 'Beta', 'bob@beta.test', 'lead', 20, ${now}, ${now}, ${now})`,
    `INSERT INTO deals (id, owner_sub, title, company_id, contact_id, value, stage, position, close_date, version, created_at, updated_at)
       VALUES ('a-d1', 'owner-a', 'Alpha open', 'a-co', 'a-p1', 12000, 'proposal', 1, '2026-12-01', 0, ${now}, ${now})`,
    `INSERT INTO deals (id, owner_sub, title, company_id, contact_id, value, stage, position, close_date, version, created_at, updated_at)
       VALUES ('a-d2', 'owner-a', 'Alpha won', 'a-co', 'a-p1', 5000, 'won', 2, '2026-10-02', 0, ${now}, ${now})`,
    `INSERT INTO deals (id, owner_sub, title, company_id, contact_id, value, stage, position, close_date, version, created_at, updated_at)
       VALUES ('b-d1', 'owner-b', 'Beta open', 'b-co', 'b-p1', 8000, 'negotiation', 1, '2026-12-15', 0, ${now}, ${now})`,
    `INSERT INTO activities (id, owner_sub, kind, body, contact_id, deal_id, company_id, created_at)
       VALUES ('a-ac1', 'owner-a', 'note', 'Alpha note', 'a-p1', 'a-d1', 'a-co', ${now})`,
    `INSERT INTO activities (id, owner_sub, kind, body, contact_id, deal_id, company_id, created_at)
       VALUES ('b-ac1', 'owner-b', 'call', 'Beta call', 'b-p1', 'b-d1', 'b-co', ${now})`,
    `INSERT INTO tasks (id, owner_sub, title, due_at, done_at, contact_id, deal_id, created_at)
       VALUES ('a-t1', 'owner-a', 'Alpha task', ${now + 86_400_000}, NULL, 'a-p1', 'a-d1', ${now})`,
    `INSERT INTO tasks (id, owner_sub, title, due_at, done_at, contact_id, deal_id, created_at)
       VALUES ('b-t1', 'owner-b', 'Beta task', ${now - 86_400_000}, ${now}, 'b-p1', 'b-d1', ${now})`,
  ]
  // One `--file` run instead of a spawn per row: local wrangler startup dominates.
  const file = join(scratch, 'seed.sql')
  writeFileSync(file, `${rows.join(';\n')};\n`)
  const result = run([wranglerBin, 'd1', 'execute', 'crm', '--local', '--persist-to', persist, `--file=${file}`])
  assert.equal(result.status, 0, `seed failed: ${output(result).slice(0, 400)}`)
}

test('a legacy database upgrades to the latest schema without losing or orphaning a row', () => {
  const first = migrate('--to', '7')
  assert.equal(first.status, 0, output(first))
  assert.match(output(first), /Applied 7 migration\(s\)/)

  seedLegacyData()

  const snap = verifier('snapshot', '--out', baseline)
  assert.equal(snap.status, 0, output(snap))
  const before = JSON.parse(readFileSync(baseline, 'utf8'))
  assert.equal(before.shape, 'owner_sub')
  assert.deepEqual(Object.keys(before.workspaces).sort(), ['owner-a', 'owner-b'])
  assert.equal(before.workspaces['owner-a'].companies, 1)
  assert.equal(before.workspaces['owner-a'].pipeline, 12000)
  assert.equal(before.workspaces['owner-b'].deals, 1)

  const upgrade = migrate()
  assert.equal(upgrade.status, 0, output(upgrade))
  assert.match(output(upgrade), new RegExp(`Applied ${MIGRATION_COUNT - 7} migration\\(s\\); ${MIGRATION_COUNT} total`))

  const verify = verifier('verify', '--baseline', baseline)
  const text = output(verify)
  assert.equal(verify.status, 0, `verification failed:\n${text.slice(-2000)}`)
  assert.ok(!/^FAIL/m.test(text), `unexpected failures:\n${text}`)
  const summary = text.match(/(\d+)\/(\d+) checks passed/)
  assert.ok(summary, `no summary in output:\n${text.slice(-800)}`)
  assert.equal(summary[1], summary[2], 'every check passed')

  // Two workspaces, two owner memberships, and every row rekeyed to workspace_id.
  const workspaces = sql('SELECT id, legacy_owner FROM workspaces ORDER BY legacy_owner')
  assert.deepEqual(workspaces.map((row) => row.legacy_owner), ['owner-a', 'owner-b'])
  for (const workspace of workspaces) {
    const owned = sql(`SELECT COUNT(*) AS n FROM companies WHERE workspace_id = '${workspace.id}'`)
    assert.equal(owned[0].n, 1)
  }

  // owner_sub is gone from every table and workspace_id can no longer be NULL.
  const leftovers = sql(
    "SELECT COUNT(*) AS n FROM pragma_table_info('companies') WHERE name = 'owner_sub'",
  )
  assert.equal(leftovers[0].n, 0, 'companies has no owner_sub column')
  for (const table of ['contacts', 'deals', 'activities', 'tasks', 'files', 'idempotency_keys', 'rate_limits']) {
    const found = sql(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE name = 'owner_sub'`)
    assert.equal(found[0].n, 0, `${table} has no owner_sub column`)
  }
  const notNull = sql(
    "SELECT COUNT(*) AS n FROM pragma_table_info('deals') WHERE name = 'workspace_id' AND \"notnull\" = 1",
  )
  assert.equal(notNull[0].n, 1, 'deals.workspace_id is NOT NULL')
  const legacyTable = sql("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'workspace_records'")
  assert.equal(legacyTable[0].n, 0, 'workspace_records was renamed to workspaces')

  // The verifier must fail loudly on a real regression, not only on a tampered baseline.
  run([wranglerBin, 'd1', 'execute', 'crm', '--local', '--persist-to', persist, '--command', `DELETE FROM companies WHERE id = 'a-co'`])
  const broken = verifier('verify', '--baseline', baseline)
  const brokenText = output(broken)
  assert.equal(broken.status, 1, 'losing a row must fail verification')
  assert.match(brokenText, /^FAIL/m)
  assert.match(brokenText, /total row count unchanged/)
})
