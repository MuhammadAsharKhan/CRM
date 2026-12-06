// The full matrix, not a sample: every role × action pair is asserted.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHarness, pngBytes } from './support/worker.mjs'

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

/** Adds a user row and an active membership in the harness workspace. */
function addMember(h, workspaceId, id, role) {
  const t = Date.now()
  h.db.sqlite
    .prepare(`INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`)
    .run(id, `${id}@example.test`, id, t, t)
  h.db.sqlite
    .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`)
    .run(workspaceId, id, role, t, t)
}

/** Every write route, with a body that would succeed for a role that may write. */
function writeAttempts(contactId) {
  return [
    { path: '/contacts', method: 'POST', json: { firstName: 'ViewerWrite' } },
    { path: `/contacts/${contactId}`, method: 'PATCH', json: { firstName: 'ViewerWrite' } },
    { path: `/contacts/${contactId}`, method: 'DELETE' },
    { path: '/companies', method: 'POST', json: { name: 'ViewerWrite Co' } },
    { path: '/deals', method: 'POST', json: { title: 'ViewerWrite deal' } },
    { path: '/tasks', method: 'POST', json: { title: 'ViewerWrite task' } },
    { path: '/activities', method: 'POST', json: { kind: 'note', body: 'viewer', contactId } },
    { path: '/custom-fields', method: 'POST', json: { entityType: 'contact', label: 'Viewer field', type: 'text' } },
    { path: '/pipelines', method: 'POST', json: { name: 'Viewer pipeline' } },
    { path: '/sequences', method: 'POST', json: { name: 'Viewer cadence', steps: [{ delayDays: 0 }] } },
    { path: '/goals', method: 'POST', json: { period: 'month', metric: 'revenue', target: 1 } },
    { path: '/webhooks', method: 'POST', json: { url: 'https://hooks.viewer.test/crm', events: ['deal.created'] } },
    { path: '/share-links', method: 'POST', json: { entityType: 'contact', entityId: contactId, ttlDays: 1 } },
    { path: '/invitations', method: 'POST', json: { email: 'invitee@example.test', role: 'member' } },
  ]
}

test('route level: a viewer can read every collection and write to none', async () => {
  const h = await createHarness()
  const me = await h.me()
  const contactId = (await h.request('/contacts', { method: 'POST', json: { firstName: 'ViewerRead' } })).body.contact.id

  h.setRole('viewer')
  for (const path of ['/contacts', '/companies', '/deals', '/tasks', '/activities?contactId=' + contactId, '/pipelines', '/members', '/overview', '/notifications']) {
    const response = await h.request(path)
    assert.equal(response.status, 200, `viewer GET ${path}`)
  }
  for (const attempt of writeAttempts(contactId)) {
    const response = await h.request(attempt.path, { method: attempt.method, json: attempt.json })
    assert.equal(response.status, 403, `viewer ${attempt.method} ${attempt.path} must be 403, got ${response.status}`)
    assert.equal(response.body.error, 'forbidden')
  }
  assert.ok(me.workspace.id)
})

test('route level: a member may not edit or delete another person’s record', async () => {
  const h = await createHarness()
  await h.me()
  const contact = await h.request('/contacts', { method: 'POST', json: { firstName: 'SomebodyElse' } })
  h.db.sqlite.prepare(`UPDATE contacts SET created_by = 'someone-else', assignee_id = NULL WHERE id = ?`).run(contact.body.contact.id)

  h.setRole('member')
  const patched = await h.request(`/contacts/${contact.body.contact.id}`, { method: 'PATCH', json: { firstName: 'Hijack' } })
  assert.equal(patched.status, 403)
  const deleted = await h.request(`/contacts/${contact.body.contact.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 403)
  assert.equal(h.one('SELECT COUNT(*) AS n FROM contacts WHERE id = ?', contact.body.contact.id).n, 1)
})

test('route level: only owners touch owners', async () => {
  const h = await createHarness()
  const me = await h.me()
  addMember(h, me.workspace.id, 'other-owner', 'owner')

  h.setRole('admin')
  const removed = await h.request('/members/other-owner', { method: 'DELETE' })
  assert.equal(removed.status, 403, 'an admin cannot remove an owner')
  assert.equal(removed.body.error, 'forbidden')

  const demoted = await h.request('/members/other-owner', { method: 'PATCH', json: { role: 'member' } })
  assert.equal(demoted.status, 403, 'an admin cannot change an owner’s role')

  addMember(h, me.workspace.id, 'plain-member', 'member')
  const promoted = await h.request('/members/plain-member', { method: 'PATCH', json: { role: 'owner' } })
  assert.equal(promoted.status, 403, 'an admin cannot grant ownership')

  const row = h.one(`SELECT role, status FROM memberships WHERE user_id = 'other-owner'`)
  assert.deepEqual({ ...row }, { role: 'owner', status: 'active' }, 'the owner membership is untouched')
})

test('route level: the last owner cannot be demoted or removed; a second owner unblocks both', async () => {
  const h = await createHarness()
  const me = await h.me()
  const meId = me.user.sub

  const selfDemote = await h.request(`/members/${meId}`, { method: 'PATCH', json: { role: 'member' } })
  assert.equal(selfDemote.status, 409)
  assert.equal(selfDemote.body.error, 'last_owner')

  const selfRemove = await h.request(`/members/${meId}`, { method: 'DELETE' })
  assert.equal(selfRemove.status, 409)
  assert.equal(selfRemove.body.error, 'last_owner')

  addMember(h, me.workspace.id, 'second-owner', 'member')
  const promoted = await h.request('/members/second-owner', { method: 'PATCH', json: { role: 'owner' } })
  assert.equal(promoted.status, 200, 'an owner can grant ownership')
  assert.equal(h.one(`SELECT role FROM memberships WHERE user_id = 'second-owner'`).role, 'owner')

  const nowAllowed = await h.request(`/members/${meId}`, { method: 'PATCH', json: { role: 'admin' } })
  assert.equal(nowAllowed.status, 200, 'with two owners, stepping down is allowed')
  assert.equal(h.one(`SELECT role FROM memberships WHERE user_id = ?`, meId).role, 'admin')
})

test('route level: members cannot manage members or read the audit log', async () => {
  const h = await createHarness()
  await h.me()
  addMember(h, (await h.me()).workspace.id, 'target-member', 'member')

  h.setRole('member')
  assert.equal((await h.request('/members/target-member', { method: 'DELETE' })).status, 403)
  assert.equal((await h.request('/members/target-member', { method: 'PATCH', json: { role: 'viewer' } })).status, 403)
  assert.equal((await h.request('/invitations')).status, 403)
  assert.equal((await h.request('/audit')).status, 403)

  h.setRole('viewer')
  assert.equal((await h.request('/audit')).status, 403)

  h.setRole('admin')
  assert.equal((await h.request('/audit')).status, 200)
})

test('route level: an unauthenticated write is 401, not 403', async () => {
  const h = await createHarness()
  const response = await h.request('/contacts', { method: 'POST', json: { firstName: 'NoToken' }, token: null })
  assert.equal(response.status, 401)
  assert.equal(response.body.error, 'unauthenticated')
})

test("'assigned' visibility hides other people's records from members and viewers", () => {
  const ctx = { visibility: 'assigned', isSelf: false, isAssigned: false }
  assert.equal(permissions.can('member', 'view', ctx), false)
  assert.equal(permissions.can('viewer', 'view', ctx), false)
  assert.equal(permissions.can('member', 'view', { ...ctx, isAssigned: true }), true)
  assert.equal(permissions.can('owner', 'view', ctx), true, 'owners see everything')
  assert.equal(permissions.can('member', 'view', { visibility: 'all' }), true)
})
