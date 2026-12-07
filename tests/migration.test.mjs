import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const persist = mkdtempSync(join(tmpdir(), 'crm-migrate-test-'))

after(() => rmSync(persist, { recursive: true, force: true }))

const wranglerBin = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')
// Expected counts follow the migrations folder, so adding one does not pin this
// test to a release number.
const MIGRATION_COUNT = readdirSync(join(root, 'migrations')).filter((file) => file.endsWith('.sql')).length

function run(args) {
  // No shell: the SQL argument contains spaces and quotes that a shell would split.
  return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
}

function migrate() {
  return run(['scripts/migrate.mjs', '--persist-to', persist])
}

function d1(sql) {
  return run([wranglerBin, 'd1', 'execute', 'crm', '--local', '--persist-to', persist, '--json', '--command', sql])
}

function query(sql) {
  const result = d1(sql)
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const start = output.indexOf('[')
  assert.notEqual(start, -1, `wrangler returned no JSON: ${output.slice(0, 400)}`)
  return JSON.parse(output.slice(start))[0].results
}

test('every migration file has a unique, ordered version', () => {
  const files = readdirSync(join(root, 'migrations')).filter((file) => file.endsWith('.sql')).sort()
  const versions = files.map((file) => Number(file.slice(0, 4)))
  assert.ok(versions.length >= 8, 'expected the full migration set')
  assert.deepEqual(versions, [...new Set(versions)], 'versions are unique')
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b), 'filenames sort in version order')
})

test('migrating a fresh database creates the schema and records every version', () => {
  const first = migrate()
  assert.equal(first.status, 0, first.stderr)
  assert.match(first.stdout, new RegExp(`Applied ${MIGRATION_COUNT} migration\\(s\\)`))

  const versions = query('SELECT version FROM schema_migrations ORDER BY version')
  assert.deepEqual(
    versions.map((row) => row.version),
    Array.from({ length: MIGRATION_COUNT }, (_, index) => index + 1),
  )

  const tables = query("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").map((row) => row.name)
  for (const table of [
    'activities',
    'audit_events',
    'companies',
    'contacts',
    'deals',
    'files',
    'idempotency_keys',
    'invitations',
    'memberships',
    'rate_limits',
    'schema_migrations',
    'tasks',
    'users',
    'workspaces',
  ]) {
    assert.ok(tables.includes(table), `missing table ${table} (have ${tables.join(', ')})`)
  }

  const indexes = query("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'").map((row) => row.name)
  assert.ok(indexes.length >= 5, `expected the performance indexes, found ${indexes.length}`)
})

test('re-running migrations is a no-op', () => {
  const second = migrate()
  assert.equal(second.status, 0, second.stderr)
  assert.match(second.stdout, /Schema up to date/)

  const versions = query('SELECT version FROM schema_migrations')
  assert.equal(versions.length, MIGRATION_COUNT, 'no version applied twice')
})

test('a seeded copy keeps its rows after another migrate run', () => {
  const workspaceId = `ws-mig-${Date.now()}`
  const companyId = `mig-${Date.now()}`
  d1(`INSERT INTO workspaces (id, name, created_at) VALUES ('${workspaceId}', 'Migration Test', 1)`)
  d1(`INSERT INTO companies (id, workspace_id, name, hue, created_at, updated_at) VALUES ('${companyId}', '${workspaceId}', 'Migration Test Co', 1, 1, 1)`)

  assert.equal(migrate().status, 0)
  const rows = query(`SELECT name FROM companies WHERE id = '${companyId}'`)
  assert.equal(rows.length, 1, 'the row survives a migrate run')
  assert.equal(rows[0].name, 'Migration Test Co')
})
