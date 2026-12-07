// SCHEMA_VERSION is a contract with the migration folder: if they drift, a
// deployment either rejects a healthy database or serves an un-migrated one.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { applyMigrations, d1FromSqlite } from './support/d1.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), 'crm-schema-version-'))

let dbModule

before(async () => {
  const { build } = await import('esbuild')
  const outfile = join(scratch, 'db.mjs')
  await build({
    entryPoints: [join(root, 'src/worker/db.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  dbModule = await import(pathToFileURL(outfile).href)
})

after(() => rmSync(scratch, { recursive: true, force: true }))

test('SCHEMA_VERSION equals the highest migration number', () => {
  const files = readdirSync(join(root, 'migrations')).filter((file) => file.endsWith('.sql'))
  const highest = Math.max(...files.map((file) => Number(file.slice(0, 4))))
  assert.ok(Number.isInteger(highest), 'migration filenames start with a number')
  assert.equal(
    dbModule.SCHEMA_VERSION,
    highest,
    `src/worker/db.ts says ${dbModule.SCHEMA_VERSION}, migrations reach ${highest}`,
  )
})

test('a database one migration behind is rejected with migration_required', async () => {
  const db = d1FromSqlite()
  applyMigrations(db, join(root, 'migrations'), dbModule.SCHEMA_VERSION - 1)

  await assert.rejects(
    () => dbModule.ensureSchemaVersion(db),
    (error) => error instanceof dbModule.MigrationRequiredError,
  )

  // The failure is not cached, so applying the missing migration fixes the same
  // isolate without a restart.
  const highest = Math.max(
    ...readdirSync(join(root, 'migrations'))
      .filter((file) => file.endsWith('.sql'))
      .map((file) => Number(file.slice(0, 4))),
  )
  db.sqlite
    .prepare('INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)')
    .run(highest, `upgrade-${highest}`, Date.now())
  await dbModule.ensureSchemaVersion(db)
})

test('a database at the required version passes', async () => {
  const db = d1FromSqlite()
  applyMigrations(db, join(root, 'migrations'))
  await dbModule.ensureSchemaVersion(db)
})
