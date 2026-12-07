// Workspace resolution, provisioning, identity sync and the unowned-row
// invariant, tested against real SQLite through a D1 shim (no wrangler).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { applyMigrations, d1FromSqlite } from './support/d1.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const SCRATCH = mkdtempSync(join(tmpdir(), 'crm-tenancy-'))
const RECORD_TABLES = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files']

let tenancy

before(async () => {
  const { build } = await import('esbuild')
  const outfile = join(SCRATCH, 'tenancy.mjs')
  await build({
    entryPoints: [join(root, 'src/worker/tenancy.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  tenancy = await import(pathToFileURL(outfile).href)
})

after(() => rmSync(SCRATCH, { recursive: true, force: true }))

const identity = { userId: 'new-user', email: 'new@example.com', name: 'New Person', picture: null }

function freshDb() {
  const db = d1FromSqlite()
  applyMigrations(db, join(root, 'migrations'))
  return db
}

const count = (db, sql, ...params) => db.sqlite.prepare(sql).get(...params).n

test('first use provisions a user, a workspace and an owner membership', async () => {
  const db = freshDb()
  const workspace = await tenancy.provisionWorkspace(db, identity)

  assert.equal(workspace.role, 'owner')
  assert.equal(workspace.id, tenancy.workspaceIdFor('new-user'))
  assert.ok(workspace.seededAt, 'the workspace reports when it was seeded')
  assert.match(workspace.timezone, /^[A-Za-z_/+-]+$/, 'provisioning records a timezone')

  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM users WHERE id = ?', 'new-user'), 1)
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM workspaces WHERE legacy_owner = ?', 'new-user'), 1)
  const membership = db.sqlite.prepare('SELECT role, status FROM memberships WHERE workspace_id = ? AND user_id = ?').get(workspace.id, 'new-user')
  assert.deepEqual({ ...membership }, { role: 'owner', status: 'active' })
})

test('the seed path leaves no record unowned', async () => {
  const db = freshDb()
  const workspace = await tenancy.provisionWorkspace(db, identity)
  assert.ok(count(db, 'SELECT COUNT(*) AS n FROM companies') >= 8, 'sample data was seeded')
  for (const table of RECORD_TABLES) {
    const total = count(db, `SELECT COUNT(*) AS n FROM ${table}`)
    const unowned = count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id IS NULL`)
    assert.equal(unowned, 0, `${table} has ${unowned} row(s) without a workspace_id`)
    const foreign = count(db, `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id <> ?`, workspace.id)
    assert.equal(foreign, 0, `${table} rows point at another workspace`)
  }
  for (const column of ['created_by', 'updated_by']) {
    assert.equal(count(db, `SELECT COUNT(*) AS n FROM companies WHERE ${column} IS NULL`), 0, `companies.${column}`)
  }
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM activities WHERE actor_id IS NULL'), 0, 'activities.actor_id')
})

test('provisioning twice is a no-op', async () => {
  const db = freshDb()
  const first = await tenancy.provisionWorkspace(db, identity)
  const before = count(db, 'SELECT COUNT(*) AS n FROM companies')
  const second = await tenancy.provisionWorkspace(db, identity)

  assert.equal(second.id, first.id)
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM companies'), before, 'no second copy of the sample data')
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM memberships'), 1)
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM workspaces'), 1)
})

test('an upgraded workspace is adopted without being reseeded', async () => {
  const db = freshDb()
  // What migration 0008 produced: a mapped workspace with data and no user row yet.
  const workspaceId = tenancy.workspaceIdFor('legacy-owner')
  db.sqlite
    .prepare(`INSERT INTO workspaces (id, name, demo_mode, record_visibility, timezone, created_at, legacy_owner) VALUES (?, 'Legacy Co', 0, 'all', 'UTC', 1, 'legacy-owner')`)
    .run(workspaceId)
  db.sqlite
    .prepare(`INSERT INTO companies (id, workspace_id, name, hue, created_at, updated_at) VALUES ('co-1', ?, 'Only Co', 1, 1, 1)`)
    .run(workspaceId)

  const resolved = await tenancy.resolveWorkspace(db, { userId: 'legacy-owner', email: null, name: 'Legacy Owner', picture: null })

  assert.equal(resolved.id, workspaceId)
  assert.equal(resolved.name, 'Legacy Co')
  assert.equal(resolved.seededAt, null, 'existing data is not marked as freshly seeded')
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM companies'), 1, 'no sample data was added')
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM memberships WHERE user_id = ?', 'legacy-owner'), 1, 'membership repaired')
})

test('every resolve syncs the profile from the verified token', async () => {
  const db = freshDb()
  await tenancy.resolveWorkspace(db, identity)
  const stored = () => db.sqlite.prepare('SELECT email, name, picture FROM users WHERE id = ?').get('new-user')

  assert.deepEqual({ ...stored() }, { email: 'new@example.com', name: 'New Person', picture: null })

  // Same uid, renamed in the provider: the next request updates the row.
  await tenancy.resolveWorkspace(db, { userId: 'new-user', email: 'renamed@example.com', name: 'Renamed Person', picture: 'https://img.test/a.png' })
  assert.deepEqual(
    { ...stored() },
    { email: 'renamed@example.com', name: 'Renamed Person', picture: 'https://img.test/a.png' },
  )

  // A provider that omits the email must not erase the one already known.
  await tenancy.resolveWorkspace(db, { userId: 'new-user', email: null, name: 'Renamed Person', picture: null })
  const after = stored()
  assert.equal(after.email, 'renamed@example.com')
  assert.equal(after.picture, 'https://img.test/a.png')
})

test('resolution prefers the active membership and ignores nothing else', async () => {
  const db = freshDb()
  await tenancy.provisionWorkspace(db, identity)
  db.sqlite.prepare(`INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES ('second', NULL, 'Second', 'active', 1, 1)`).run()
  const resolved = await tenancy.resolveWorkspace(db, { userId: 'second', email: null, name: 'Second', picture: null })
  assert.notEqual(resolved.id, tenancy.workspaceIdFor('new-user'))
  assert.equal(count(db, 'SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', resolved.id), 1)
})

test('a deactivated user is refused', async () => {
  const db = freshDb()
  await tenancy.provisionWorkspace(db, identity)
  db.sqlite.prepare(`UPDATE users SET status = 'deactivated' WHERE id = ?`).run('new-user')
  await assert.rejects(
    () => tenancy.resolveWorkspace(db, identity),
    (error) => error instanceof tenancy.AccessRevokedError,
  )
})
