// Firebase ID-token authentication, end to end through the real Worker:
// no token, malformed token, expired token, a valid token, profile sync and
// cross-workspace isolation.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { makeIdToken } from './support/token.mjs'

test('a request with no Authorization header is 401, not a fallback identity', async () => {
  const h = await createHarness()
  const me = await h.request('/me', { token: null })
  assert.equal(me.status, 401)
  assert.equal(me.body.error, 'unauthenticated')
  assert.match(me.headers.get('cache-control') ?? '', /private/)

  const contacts = await h.request('/contacts', { token: null })
  assert.equal(contacts.status, 401)
})

test('a malformed, unsigned-for-the-wrong-project or expired token is 401', async () => {
  const h = await createHarness()

  const garbage = await h.request('/me', { headers: { authorization: 'Bearer not-a-jwt' } })
  assert.equal(garbage.status, 401)
  assert.equal(garbage.body.error, 'unauthenticated')

  const wrongProject = await h.request('/me', {
    token: makeIdToken({ uid: 'x', email: 'x@test.dev' }, { projectId: 'another-project' }),
  })
  assert.equal(wrongProject.status, 401, 'a token for another Firebase project must not be accepted')

  const expired = await h.request('/me', { token: makeIdToken({ uid: 'late', email: 'late@test.dev' }, { expiresIn: -120 }) })
  assert.equal(expired.status, 401)

  const noBearerScheme = await h.request('/me', { headers: { authorization: makeIdToken() } })
  assert.equal(noBearerScheme.status, 401)
})

test('a valid token returns the user, workspace and role', async () => {
  const h = await createHarness()
  const me = await h.request('/me')
  assert.equal(me.status, 200, JSON.stringify(me.body))
  assert.equal(me.body.user.sub, 'local-user')
  assert.equal(me.body.user.email, 'alex@yourcompany.com')
  assert.equal(me.body.user.name, 'Alex Morgan')
  assert.match(me.body.workspace.id, /^ws-/)
  assert.equal(me.body.workspace.role, 'owner')
  assert.equal(typeof me.body.workspace.timezone, 'string')
  assert.equal(me.body.capabilities.database, true)
})

test('the users row follows the verified token on every request', async () => {
  const h = await createHarness()
  await h.request('/me')

  const before = h.one('SELECT email, name FROM users WHERE id = ?', 'local-user')
  assert.equal(before.name, 'Alex Morgan')

  h.actAs({ uid: 'local-user', email: 'alex@yourcompany.com', name: 'Alexandra Morgan' })
  const me = await h.request('/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.user.name, 'Alexandra Morgan')

  const after = h.one('SELECT name FROM users WHERE id = ?', 'local-user')
  assert.equal(after.name, 'Alexandra Morgan', 'the database row was updated, not just the response')
})

test('a record from another workspace is 404, never visible', async () => {
  const h = await createHarness()
  const mine = await h.request('/contacts', { method: 'POST', json: { firstName: 'Alice' } })
  assert.equal(mine.status, 201, JSON.stringify(mine.body))
  const contactId = mine.body.contact.id

  h.actAs({ uid: 'other-user', email: 'other@example.test', name: 'Other Person' })
  const foreign = await h.request(`/contacts/${contactId}`)
  assert.equal(foreign.status, 404)

  const patch = await h.request(`/contacts/${contactId}`, { method: 'PATCH', json: { title: 'Hijacked' } })
  assert.equal(patch.status, 404)

  const del = await h.request(`/contacts/${contactId}`, { method: 'DELETE' })
  assert.equal(del.status, 200, 'delete is idempotent')
  const stillThere = h.one('SELECT COUNT(*) AS n FROM contacts WHERE id = ?', contactId)
  assert.equal(stillThere.n, 1, 'the other user’s delete removed nothing')

  const list = await h.request('/contacts')
  assert.ok(!list.body.items.some((contact) => contact.id === contactId), 'it does not appear in their list')
})
