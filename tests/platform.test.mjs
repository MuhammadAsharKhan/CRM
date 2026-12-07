// The platform control plane: who gets in, what it may see, and what every
// mutation leaves behind.
//
// The operator account is named by SUPERADMIN_EMAILS in .dev.vars (written by
// scripts/test.mjs), so these tests exercise the same bootstrap path production
// uses — no test-only "make me an admin" route exists to call.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

import { api, apiAs, userFixture } from './support.mjs'

const admin = { uid: 'platform-admin', email: 'ops@example.test', name: 'Ops' }

/** Makes sure the operator's `users` row exists before the platform surface looks for it. */
async function ensureAdmin() {
  const me = await apiAs(admin, '/me')
  assert.equal(me.status, 200, `admin /me failed: ${me.status} ${JSON.stringify(me.body)}`)
}

test('a normal user gets 404 from the platform API, not 403', async () => {
  const stranger = userFixture()
  const me = await apiAs(stranger, '/me')
  assert.equal(me.status, 200)

  const overview = await apiAs(stranger, '/platform/overview')
  assert.equal(overview.status, 404, 'the endpoint must not reveal that it exists')
  assert.equal(overview.body?.error, 'not_found')

  const list = await apiAs(stranger, '/platform/workspaces')
  assert.equal(list.status, 404)

  const noToken = await api('/platform/overview', { token: null })
  assert.equal(noToken.status, 404)
})

test('an operator lists workspaces with aggregate counts and no record content', async () => {
  await ensureAdmin()
  const response = await apiAs(admin, '/platform/workspaces?pageSize=10')
  assert.equal(response.status, 200, JSON.stringify(response.body))
  assert.ok(Array.isArray(response.body.items))
  assert.ok(response.body.items.length > 0, 'at least the operator workspace exists')

  const allowed = [
    'id',
    'name',
    'ownerEmail',
    'memberCount',
    'recordCounts',
    'storageBytes',
    'status',
    'createdAt',
    'lastActivityAt',
  ].sort()
  for (const workspace of response.body.items) {
    assert.deepEqual(Object.keys(workspace).sort(), allowed)
    assert.deepEqual(Object.keys(workspace.recordCounts).sort(), ['companies', 'contacts', 'deals', 'tasks'])
    // The counts are numbers, never rows.
    for (const value of Object.values(workspace.recordCounts)) assert.equal(typeof value, 'number')
  }
})

test('there is no route that returns a tenant record from the platform API', async () => {
  await ensureAdmin()
  const list = await apiAs(admin, '/platform/workspaces?pageSize=1')
  const workspaceId = list.body.items[0].id
  for (const path of [`/platform/workspaces/${workspaceId}/contacts`, `/platform/workspaces/${workspaceId}/deals`, `/platform/contacts`]) {
    const response = await apiAs(admin, path)
    assert.equal(response.status, 404, `${path} must not exist`)
  }
})

test('suspending a workspace refuses its members, and unsuspending restores them', async () => {
  const tenant = userFixture()
  const me = await apiAs(tenant, '/me')
  assert.equal(me.status, 200)
  const workspaceId = me.body.workspace.id

  const before = await apiAs(tenant, '/contacts')
  assert.equal(before.status, 200)

  const suspend = await apiAs(admin, `/platform/workspaces/${workspaceId}/suspend`, { method: 'POST', json: { reason: 'Test suspension' } })
  assert.equal(suspend.status, 200, JSON.stringify(suspend.body))
  assert.equal(suspend.body.status, 'suspended')

  const blocked = await apiAs(tenant, '/contacts')
  assert.equal(blocked.status, 403)
  assert.equal(blocked.body?.error, 'workspace_suspended')

  const detail = await apiAs(admin, `/platform/workspaces/${workspaceId}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.status, 'suspended')

  const unsuspend = await apiAs(admin, `/platform/workspaces/${workspaceId}/unsuspend`, { method: 'POST', json: {} })
  assert.equal(unsuspend.status, 200)
  assert.equal(unsuspend.body.status, 'active')

  const after = await apiAs(tenant, '/contacts')
  assert.equal(after.status, 200)
})

test('every platform mutation writes an audit row outside any workspace', async () => {
  const tenant = userFixture()
  const me = await apiAs(tenant, '/me')
  const workspaceId = me.body.workspace.id

  await apiAs(admin, `/platform/workspaces/${workspaceId}/suspend`, { method: 'POST', json: { reason: 'Audit check' } })
  await apiAs(admin, `/platform/workspaces/${workspaceId}/unsuspend`, { method: 'POST', json: {} })
  const reset = await apiAs(admin, '/platform/demo/reset', { method: 'POST', json: {} })
  assert.equal(typeof reset.body?.reset, 'boolean', 'the reset reports whether a demo workspace existed')

  const audit = await apiAs(admin, '/platform/audit?pageSize=20')
  assert.equal(audit.status, 200, JSON.stringify(audit.body))
  const actions = audit.body.items.map((entry) => entry.action)
  assert.ok(actions.includes('platform.workspace.suspend'), `missing suspend in ${actions.join(', ')}`)
  assert.ok(actions.includes('platform.demo.reset'), `missing demo reset in ${actions.join(', ')}`)

  // Platform rows never appear in a workspace's own audit view.
  const tenantAudit = await apiAs(tenant, '/audit')
  assert.equal(tenantAudit.status, 200)
  const tenantActions = (tenantAudit.body.items ?? []).map((entry) => entry.action)
  assert.ok(!tenantActions.some((action) => action.startsWith('platform.')), 'platform actions must not leak into a tenant log')
})

test('the kill switch pauses AI work and leaves cheap reads alone', async () => {
  await ensureAdmin()
  const enable = await apiAs(admin, '/platform/kill-switch', { method: 'POST', json: { enabled: true, reason: 'Load test' } })
  assert.equal(enable.status, 200, JSON.stringify(enable.body))
  assert.equal(enable.body.enabled, true)

  const tenant = userFixture()
  await apiAs(tenant, '/me')

  const ai = await apiAs(tenant, '/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: 'x' } })
  assert.equal(ai.status, 503)
  assert.equal(ai.body?.error, 'service_busy')
  assert.ok(ai.headers.get('retry-after'), 'a 503 must tell the client when to retry')

  const contacts = await apiAs(tenant, '/contacts')
  assert.equal(contacts.status, 200)

  const disable = await apiAs(admin, '/platform/kill-switch', { method: 'POST', json: { enabled: false, reason: 'Load test over' } })
  assert.equal(disable.status, 200)
  assert.equal(disable.body.enabled, false)
})

test('bootstrap is idempotent: repeated platform requests keep working', async () => {
  const first = await apiAs(admin, '/platform/overview')
  const second = await apiAs(admin, '/platform/overview')
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(first.body.totals.workspaces >= 1, true)
})

test('the control-plane lint passes on the real source tree', () => {
  const result = spawnSync(process.execPath, ['scripts/check-control-plane.mjs'], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr || result.stdout)
  assert.match(result.stdout, /control-plane check/)
})
