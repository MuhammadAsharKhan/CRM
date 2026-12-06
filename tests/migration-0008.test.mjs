// Every migration on a fresh database: they all apply in order, `owner_sub` and
// the legacy workspaces table are gone, every tenant table is keyed by a NOT
// NULL workspace_id with its foreign key, and the schema is usable end to end.
// The expected count comes from the migrations folder, so adding a migration
// does not silently invalidate this test.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const persist = mkdtempSync(join(tmpdir(), 'crm-0008-'))
const wranglerBin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
const TENANT_TABLES = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files', 'usage_counters', 'r2_ops']
const MIGRATIONS = readdirSync(join(root, 'migrations'))
  .filter((file) => file.endsWith('.sql'))
  .sort()

after(() => rmSync(persist, { recursive: true, force: true }))

function run(args) {
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
}

function sql(command) {
  const result = run([wranglerBin, 'd1', 'execute', 'crm', '--local', '--persist-to', persist, '--json', '--command', command])
  const text = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const start = text.indexOf('[')
  assert.notEqual(start, -1, `wrangler returned no JSON: ${text.slice(0, 400)}`)
  return JSON.parse(text.slice(start))[0].results
}

test('every migration applies cleanly to a fresh database', () => {
  const migrate = run(['scripts/migrate.mjs', '--persist-to', persist])
  assert.equal(migrate.status, 0, `${migrate.stdout ?? ''}${migrate.stderr ?? ''}`)
  assert.match(migrate.stdout, new RegExp(`Applied ${MIGRATIONS.length} migration\\(s\\)`))

  const versions = sql('SELECT version FROM schema_migrations ORDER BY version').map((row) => row.version)
  assert.deepEqual(
    versions,
    MIGRATIONS.map((_, index) => index + 1),
  )
})

test('no table has an owner_sub column and the legacy workspaces table is gone', () => {
  const tables = sql("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => row.name)
  assert.ok(tables.includes('workspaces'), 'workspace_records was renamed to workspaces')
  assert.ok(!tables.includes('workspace_records'), 'the temporary name is gone')

  // Engine-internal tables (`sqlite_*`, and the `_cf_METADATA` bookkeeping table
  // local D1 creates) are not part of the schema and deny pragma access.
  for (const table of tables.filter((name) => !name.startsWith('sqlite_') && !name.startsWith('_cf_'))) {
    const found = sql(`SELECT COUNT(*) AS n FROM pragma_table_info('${table}') WHERE name = 'owner_sub'`)
    assert.equal(found[0].n, 0, `${table} still has owner_sub`)
  }
})

test('every tenant table is keyed by a NOT NULL workspace_id with a foreign key', () => {
  for (const table of TENANT_TABLES) {
    const column = sql(`SELECT "notnull" AS nn FROM pragma_table_info('${table}') WHERE name = 'workspace_id'`)
    assert.equal(column.length, 1, `${table}.workspace_id exists`)
    assert.equal(column[0].nn, 1, `${table}.workspace_id is NOT NULL`)

    const keys = sql(`SELECT "table" AS parent FROM pragma_foreign_key_list('${table}')`)
    assert.ok(
      keys.some((key) => key.parent === 'workspaces'),
      `${table} references workspaces (have ${keys.map((key) => key.parent).join(', ') || 'none'})`,
    )
  }
})

test('workspaces carries its timezone and the schema accepts a full workspace', () => {
  const tz = sql("SELECT dflt_value AS value FROM pragma_table_info('workspaces') WHERE name = 'timezone'")
  assert.equal(tz.length, 1, 'workspaces.timezone exists')
  assert.match(String(tz[0].value), /UTC/)

  const now = Date.now()
  sql(`INSERT INTO workspaces (id, name, created_at) VALUES ('ws-fresh', 'Fresh', ${now})`)
  sql(`INSERT INTO companies (id, workspace_id, name, hue, created_at, updated_at) VALUES ('co-fresh', 'ws-fresh', 'Fresh Co', 10, ${now}, ${now})`)
  sql(`INSERT INTO contacts (id, workspace_id, company_id, first_name, last_name, status, hue, last_activity_at, created_at, updated_at)
       VALUES ('p-fresh', 'ws-fresh', 'co-fresh', 'Fresh', 'Person', 'lead', 10, ${now}, ${now}, ${now})`)
  sql(`INSERT INTO deals (id, workspace_id, title, company_id, contact_id, value, stage, position, created_at, updated_at)
       VALUES ('d-fresh', 'ws-fresh', 'Fresh deal', 'co-fresh', 'p-fresh', 1000, 'won', 1, ${now}, ${now})`)

  const rows = sql(`SELECT (SELECT COUNT(*) FROM deals WHERE workspace_id = 'ws-fresh') AS deals`)
  assert.equal(rows[0].deals, 1)

  // A row without a workspace is refused by the database itself.
  const refused = run([
    wranglerBin,
    'd1',
    'execute',
    'crm',
    '--local',
    '--persist-to',
    persist,
    '--command',
    `INSERT INTO deals (id, workspace_id, title, value, stage, position, created_at, updated_at) VALUES ('d-bad', NULL, 'Orphan', 0, 'lead', 0, 1, 1)`,
  ])
  assert.notEqual(refused.status, 0, 'workspace_id NOT NULL rejects an ownerless row')
})
