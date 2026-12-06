// Authentication edge cases through the real Worker: every way a token can be
// missing, stale, foreign or revoked, and the throttle that stops guessing.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { makeIdToken } from './support/token.mjs'

let ipCounter = 0
/** A fresh client address per test, so one test's failures never throttle another. */
const freshIp = () => `198.18.${Math.floor(ipCounter / 200)}.${(ipCounter++ % 200) + 1}`

test('no bearer, a malformed token, an expired token and a foreign-project token are all 401', async () => {
  const h = await createHarness()
  const person = { uid: 'edge-user', email: 'edge@example.test', name: 'Edge' }

  const cases = [
    { label: 'missing', init: { token: null } },
    { label: 'malformed', init: { headers: { authorization: 'Bearer not-a-jwt' } } },
    { label: 'no scheme', init: { headers: { authorization: makeIdToken(person) } } },
    { label: 'empty bearer', init: { headers: { authorization: 'Bearer ' } } },
    { label: 'expired', init: { token: makeIdToken(person, { expiresIn: -120 }) } },
    { label: 'another project', init: { token: makeIdToken(person, { projectId: 'someone-elses-project' }) } },
  ]

  for (const item of cases) {
    const response = await h.request('/me', { ...item.init, headers: { 'x-forwarded-for': freshIp(), ...(item.init.headers ?? {}) } })
    assert.equal(response.status, 401, `${item.label}: expected 401, got ${response.status}`)
    assert.equal(response.body.error, 'unauthenticated', `${item.label}: ${JSON.stringify(response.body)}`)
    assert.match(response.headers.get('cache-control') ?? '', /private/, item.label)
  }
})

test('a valid token for the same project is accepted, and its profile is synced', async () => {
  const h = await createHarness()
  const person = { uid: 'edge-user', email: 'edge@example.test', name: 'Edge Person' }
  h.actAs(person)
  const me = await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })
  assert.equal(me.status, 200, JSON.stringify(me.body))
  assert.equal(me.body.user.sub, person.uid)
  assert.equal(h.one('SELECT email FROM users WHERE id = ?', person.uid).email, person.email)
})

test('a deactivated user is refused with 403 access_revoked on every request', async () => {
  const h = await createHarness()
  const person = { uid: 'disabled-user', email: 'disabled@example.test', name: 'Disabled' }
  h.actAs(person)
  assert.equal((await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })).status, 200)

  h.db.sqlite.prepare(`UPDATE users SET status = 'deactivated' WHERE id = ?`).run(person.uid)
  const me = await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })
  assert.equal(me.status, 403)
  assert.equal(me.body.error, 'access_revoked')

  const contacts = await h.request('/contacts', { headers: { 'x-forwarded-for': freshIp() } })
  assert.equal(contacts.status, 403)
  assert.equal(contacts.body.error, 'access_revoked')
})

test('a removed membership is 403 access_revoked, not a fresh empty workspace', async () => {
  const h = await createHarness()
  const person = { uid: 'removed-user', email: 'removed@example.test', name: 'Removed' }
  h.actAs(person)
  const first = await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })
  assert.equal(first.status, 200)

  h.db.sqlite.prepare(`UPDATE memberships SET status = 'deactivated' WHERE user_id = ?`).run(person.uid)
  const second = await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })
  assert.equal(second.status, 403)
  assert.equal(second.body.error, 'access_revoked')
  assert.equal(
    h.db.sqlite.prepare('SELECT COUNT(*) AS n FROM workspaces WHERE legacy_owner = ?').get(person.uid).n,
    1,
    'no replacement workspace was provisioned',
  )
})

test('ten failed sign-ins from one address are 401 and the eleventh is 429 with Retry-After', async () => {
  const h = await createHarness()
  const ip = freshIp()
  const bad = { authorization: 'Bearer not-a-jwt', 'x-forwarded-for': ip }

  for (let attempt = 1; attempt <= 10; attempt += 1) {
    const response = await h.request('/me', { headers: bad })
    assert.equal(response.status, 401, `attempt ${attempt}`)
    assert.equal(response.body.error, 'unauthenticated')
  }

  const throttled = await h.request('/me', { headers: bad })
  assert.equal(throttled.status, 429, 'the eleventh failure is throttled')
  assert.equal(throttled.body.error, 'rate_limited')
  const retryAfter = Number(throttled.headers.get('retry-after'))
  assert.ok(retryAfter > 0 && retryAfter <= 60, `Retry-After should be a positive number of seconds, got ${retryAfter}`)

  // Another address is unaffected: the bucket is per IP.
  const other = await h.request('/me', { headers: { authorization: 'Bearer not-a-jwt', 'x-forwarded-for': freshIp() } })
  assert.equal(other.status, 401)
})

test('a well-formed token from a different project cannot ride on a previous session', async () => {
  const h = await createHarness()
  h.actAs({ uid: 'edge-user', email: 'edge@example.test', name: 'Edge' })
  assert.equal((await h.request('/me', { headers: { 'x-forwarded-for': freshIp() } })).status, 200)

  const foreign = await h.request('/me', {
    token: makeIdToken({ uid: 'edge-user', email: 'edge@example.test' }, { projectId: 'attacker-project' }),
    headers: { 'x-forwarded-for': freshIp() },
  })
  assert.equal(foreign.status, 401)
  assert.equal(foreign.body.error, 'unauthenticated')
})
