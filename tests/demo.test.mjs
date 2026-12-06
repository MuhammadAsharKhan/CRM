// The public demo: readable without a token, writable by nobody, and reset by
// the nightly cron without ever doubling its data.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'

test('the demo answers without a token and reports a read-only workspace', async () => {
  const h = await createHarness()

  const me = await h.request('/demo/me', { token: null })
  assert.equal(me.status, 200, JSON.stringify(me.body))
  assert.equal(me.body.workspace.demoMode, true)
  assert.equal(me.body.workspace.role, 'viewer', 'a visitor is never an owner')
  assert.equal(me.body.workspace.onboarded, true, 'the demo never asks to be set up')
  assert.ok(me.body.workspace.seededAt, 'the demo workspace is seeded')
  assert.match(me.body.workspace.name, /demo/i)

  // Real data, not fixtures in the client.
  const contacts = await h.request('/demo/contacts?pageSize=5', { token: null })
  assert.equal(contacts.status, 200, JSON.stringify(contacts.body))
  assert.ok(contacts.body.items.length > 0, 'the demo has contacts')
  assert.ok(contacts.body.items.length <= 5)

  const deals = await h.request('/demo/deals', { token: null })
  assert.equal(deals.status, 200)
  assert.ok(deals.body.items.length > 0, 'the demo has deals')

  const overview = await h.request('/demo/overview', { token: null })
  assert.equal(overview.status, 200)
  assert.ok(overview.body.kpis.pipelineValue > 0, 'the dashboard has numbers')
})

test('every write against the demo is refused before it reaches a handler', async () => {
  const h = await createHarness()
  // The demo is created on first use; snapshot after that, before any write.
  await h.request('/demo/me', { token: null })
  const before = h.one('SELECT COUNT(*) AS n FROM contacts WHERE workspace_id = ?', 'ws-demo').n

  const attempts = [
    h.request('/demo/contacts', { method: 'POST', token: null, json: { firstName: 'Nope', lastName: 'Nope' } }),
    h.request('/demo/deals', { method: 'POST', token: null, json: { title: 'Nope', value: 1 } }),
    h.request('/demo/tasks', { method: 'POST', token: null, json: { title: 'Nope' } }),
    h.request('/demo/workspace', { method: 'PATCH', token: null, json: { name: 'Hacked' } }),
    h.request('/demo/workspace/reset', { method: 'POST', token: null }),
    h.request('/demo/workspace/data', { method: 'DELETE', token: null }),
  ]

  for (const attempt of attempts) {
    const response = await attempt
    assert.equal(response.status, 403, JSON.stringify(response.body))
    assert.equal(response.body.error, 'read_only_demo')
  }

  assert.equal(h.one('SELECT COUNT(*) AS n FROM contacts WHERE workspace_id = ?', 'ws-demo').n, before, 'nothing was written')
  assert.equal(h.one('SELECT name FROM workspaces WHERE id = ?', 'ws-demo').name, 'Acme Co (demo)', 'the name is untouched')
})

test('the demo is a separate workspace from every signed-in one', async () => {
  const h = await createHarness()
  const me = await h.me()
  const demo = await h.request('/demo/me', { token: null })

  assert.notEqual(demo.body.workspace.id, me.workspace.id)
  assert.equal(me.workspace.demoMode, false)

  // The authenticated API stays closed without a token.
  const anonymous = await h.request('/me', { token: null })
  assert.equal(anonymous.status, 401)
})

test('the nightly reset reseeds the demo instead of doubling it', async () => {
  const h = await createHarness()
  await h.request('/demo/me', { token: null })

  const seeded = (table) => h.one(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`, 'ws-demo').n
  const companies = seeded('companies')
  const contacts = seeded('contacts')

  const pending = []
  await h.worker.scheduled({}, h.env, { waitUntil: (promise) => pending.push(promise) })
  await Promise.all(pending)

  assert.equal(seeded('companies'), companies, 'companies are replaced, not appended')
  assert.equal(seeded('contacts'), contacts, 'contacts are replaced, not appended')
  assert.ok(seeded('deals') > 0, 'the demo still has data after the reset')

  const me = await h.request('/demo/me', { token: null })
  assert.equal(me.status, 200)
  assert.ok(me.body.workspace.seededAt, 'the workspace reports the new seed')
})
