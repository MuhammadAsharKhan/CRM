import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { BASE, api, cleanup, createContact, originHeaders } from './support.mjs'

after(cleanup)

test('the workspace has one owner and /me describes it', async () => {
  const me = await api('/me')
  assert.equal(me.status, 200)
  assert.equal(me.body.user.sub, 'local-user')
  assert.equal(me.body.capabilities.database, true)
  assert.equal(typeof me.body.workspace.name, 'string')
  assert.match(me.headers.get('cache-control') ?? '', /private/)
  assert.equal(me.headers.get('set-cookie'), null, 'no session cookie is issued')
})

test('mutations require a same-origin request', async () => {
  const missing = await fetch(`${BASE}/api/contacts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(missing.status, 403)
  assert.equal((await missing.json()).error, 'forbidden')

  const foreign = await fetch(`${BASE}/api/contacts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: '{}',
  })
  assert.equal(foreign.status, 403)

  const nullOrigin = await fetch(`${BASE}/api/contacts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'null' },
    body: '{}',
  })
  assert.equal(nullOrigin.status, 403)

  const own = await api('/contacts', { method: 'POST', json: { firstName: 'Origin Check' } })
  assert.equal(own.status, 201)
  await api(`/contacts/${own.body.contact.id}`, { method: 'DELETE' })
})

test('reads are public to the workspace and never cached', async () => {
  const contacts = await api('/contacts?pageSize=1')
  assert.equal(contacts.status, 200)
  assert.match(contacts.headers.get('cache-control') ?? '', /private/)
  assert.equal(contacts.headers.get('set-cookie'), null)
})

test('health is public, carries a request id and is not cached', async () => {
  const health = await fetch(`${BASE}/api/health`)
  assert.equal(health.status, 200)
  const body = await health.json()
  assert.equal(body.ok, true)
  assert.equal(typeof body.appVersion, 'string')
  assert.ok(health.headers.get('x-request-id'))
  assert.match(health.headers.get('cache-control') ?? '', /no-store/)
})

test('unknown API routes 404 with a stable code, pages fall through to the app', async () => {
  const missing = await api('/nope')
  assert.equal(missing.status, 404)
  assert.equal(missing.body.error, 'not_found')

  const page = await fetch(`${BASE}/contacts`)
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-type') ?? '', /text\/html/)
})

test('responses carry security headers and no CORS grant', async () => {
  const response = await api('/contacts?pageSize=1')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('access-control-allow-origin'), null)
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'self'/)
})

test('a same-origin mutation is accepted with the caller-supplied origin headers', async () => {
  const id = await createContact()
  const detail = await api(`/contacts/${id}`, { headers: originHeaders })
  assert.equal(detail.status, 200)
  assert.equal(detail.body.contact.id, id)
})
