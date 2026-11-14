// The full matrix, not a sample: every role × action pair is asserted.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), 'crm-permissions-'))

let permissions

before(async () => {
  const { build } = await import('esbuild')
  const outfile = join(scratch, 'permissions.mjs')
  await build({
    entryPoints: [join(root, 'src/worker/permissions.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  permissions = await import(pathToFileURL(outfile).href)
})

after(() => rmSync(scratch, { recursive: true, force: true }))

const ACTIONS = [
  'view',
  'create',
  'update',
  'delete',
  'assign',
  'export',
  'manage_settings',
  'manage_members',
  'manage_audit',
  'destructive',
]

/** docs/multiuser-design.md §5, transcribed: true = allowed. */
const EXPECTED = {
  owner: { view: true, create: true, update: true, delete: true, assign: true, export: true, manage_settings: true, manage_members: true, manage_audit: true, destructive: true },
  admin: { view: true, create: true, update: true, delete: true, assign: true, export: true, manage_settings: true, manage_members: true, manage_audit: true, destructive: false },
  member: { view: true, create: true, update: true, delete: true, assign: true, export: false, manage_settings: false, manage_members: false, manage_audit: false, destructive: false },
  viewer: { view: true, create: false, update: false, delete: false, assign: false, export: false, manage_settings: false, manage_members: false, manage_audit: false, destructive: false },
}

test('every role × action pair matches the design matrix', () => {
  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    for (const action of ACTIONS) {
      assert.equal(
        permissions.can(role, action),
        EXPECTED[role][action],
        `${role} / ${action} should be ${EXPECTED[role][action] ? 'allowed' : 'denied'}`,
      )
    }
  }
})

test('an unknown role can do nothing', () => {
  for (const action of ACTIONS) assert.equal(permissions.can('intern', action), false, action)
})

test('members may delete only what they created or are assigned', () => {
  const me = 'user-1'
  const own = { created_by: me, assignee_id: null }
  const assigned = { created_by: 'someone-else', assignee_id: me }
  const neither = { created_by: 'someone-else', assignee_id: 'third' }
  const unassigned = { created_by: null, assignee_id: null }

  assert.equal(permissions.canDeleteRecord('member', me, own), true)
  assert.equal(permissions.canDeleteRecord('member', me, assigned), true)
  assert.equal(permissions.canDeleteRecord('member', me, neither), false)
  assert.equal(permissions.canDeleteRecord('member', me, unassigned), false, 'no owner information means no delete')

  assert.equal(permissions.canUpdateRecord('member', me, own), true)
  assert.equal(permissions.canUpdateRecord('member', me, neither), false)
})

test('owners and admins may delete anything; viewers nothing', () => {
  const stranger = { created_by: 'someone-else', assignee_id: 'third' }
  assert.equal(permissions.canDeleteRecord('owner', 'user-1', stranger), true)
  assert.equal(permissions.canDeleteRecord('admin', 'user-1', stranger), true)
  assert.equal(permissions.canDeleteRecord('viewer', 'user-1', stranger), false)
})

test('uploaded_by and actor_id count as ownership', () => {
  assert.deepEqual(permissions.ownershipOf({ uploaded_by: 'user-1' }, 'user-1'), { isSelf: true, isAssigned: false })
  assert.deepEqual(permissions.ownershipOf({ actor_id: 'user-1' }, 'user-1'), { isSelf: true, isAssigned: false })
  assert.equal(permissions.canDeleteRecord('member', 'user-1', { uploaded_by: 'user-1' }), true)
  assert.equal(permissions.canDeleteRecord('member', 'user-1', { actor_id: 'user-2' }), false)
})

test("'assigned' visibility hides other people's records from members and viewers", () => {
  const ctx = { visibility: 'assigned', isSelf: false, isAssigned: false }
  assert.equal(permissions.can('member', 'view', ctx), false)
  assert.equal(permissions.can('viewer', 'view', ctx), false)
  assert.equal(permissions.can('member', 'view', { ...ctx, isAssigned: true }), true)
  assert.equal(permissions.can('owner', 'view', ctx), true, 'owners see everything')
  assert.equal(permissions.can('member', 'view', { visibility: 'all' }), true)
})
