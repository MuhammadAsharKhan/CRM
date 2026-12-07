// Security headers on every response (JSON, errors, downloads, HTML, assets) and
// the rate-limit contract: fixed windows, workspace/IP keys, Retry-After.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness, pngBytes, ORIGIN } from './support/worker.mjs'

const IP = '203.0.113.77'

function assertSecurityHeaders(headers, label, { embeddable = false, secure = false } = {}) {
  const csp = headers.get('content-security-policy') ?? ''
  assert.match(csp, /default-src 'self'/, `${label}: CSP default-src`)
  assert.match(csp, /script-src 'self'/, `${label}: CSP script-src is first-party`)
  assert.doesNotMatch(csp, /unsafe-eval/, `${label}: CSP never allows eval`)
  assert.match(csp, /object-src 'none'/, `${label}: CSP object-src`)
  assert.match(csp, /base-uri 'self'/, `${label}: CSP base-uri`)
  assert.equal(headers.get('x-content-type-options'), 'nosniff', `${label}: nosniff`)
  assert.equal(headers.get('referrer-policy'), 'no-referrer', `${label}: referrer policy`)
  assert.equal(headers.get('cross-origin-resource-policy'), 'same-origin', `${label}: CORP`)
  assert.equal(headers.get('access-control-allow-origin'), null, `${label}: no CORS grant`)
  if (embeddable) {
    assert.match(csp, /frame-ancestors \*/, `${label}: a public form may be framed`)
    assert.equal(headers.get('x-frame-options'), null, `${label}: no X-Frame-Options on embeddable pages`)
  } else {
    assert.match(csp, /frame-ancestors 'none'/, `${label}: frame-ancestors none`)
    assert.equal(headers.get('x-frame-options'), 'DENY', `${label}: X-Frame-Options DENY`)
  }
  if (secure) {
    assert.match(headers.get('strict-transport-security') ?? '', /max-age=\d{7,}/, `${label}: HSTS over https`)
  }
}

test('every response carries the security header set, including errors and downloads', async () => {
  const h = await createHarness()
  const me = await h.me()
  const contact = await h.request('/contacts', { method: 'POST', json: { firstName: 'HeaderHost' } })
  const file = await h.upload('/files', {
    bytes: pngBytes(),
    name: 'headers.png',
    type: 'image/png',
    fields: { contactId: contact.body.contact.id },
  })
  assert.equal(file.status, 201)

  const responses = [
    { label: 'json success', response: await h.request('/me') },
    { label: 'json 404', response: await h.request('/contacts/does-not-exist') },
    { label: 'unauthorized 401', response: await h.request('/me', { token: null }) },
    { label: 'validation 400', response: await h.request('/contacts', { method: 'POST', json: {} }) },
  ]

  for (const item of responses) assertSecurityHeaders(item.response.headers, item.label)

  // A download is built by the route with its own Headers object; the outer
  // middleware must still merge the policy into it.
  const download = await h.app.fetch(
    new Request(`${ORIGIN}/api/files/${file.body.file.id}`, {
      headers: { authorization: `Bearer ${await import('./support/token.mjs').then((m) => m.makeIdToken())}` },
    }),
    h.env,
    { waitUntil() {}, passThroughOnException() {} },
  )
  assert.equal(download.status, 200)
  assertSecurityHeaders(download.headers, 'file download')

  // Static assets and the app shell go through ASSETS.fetch (immutable headers).
  const page = await h.app.fetch(new Request(`${ORIGIN}/contacts`), h.env, { waitUntil() {}, passThroughOnException() {} })
  assert.equal(page.status, 200)
  assertSecurityHeaders(page.headers, 'app shell')

  const asset = await h.app.fetch(new Request(`${ORIGIN}/assets/app.js`), h.env, { waitUntil() {}, passThroughOnException() {} })
  assertSecurityHeaders(asset.headers, 'static asset')
  assert.ok(me.workspace.id)
})

test('a public lead-form page is the only embeddable surface', async () => {
  const h = await createHarness()
  h.actAs({ uid: 'embed-owner', email: 'embed@example.test', name: 'Embed' })
  await h.me()
  const form = await h.request('/lead-forms', { method: 'POST', json: { name: 'Embedded form' } })
  assert.equal(form.status, 201)

  const page = await h.app.fetch(new Request(`${ORIGIN}/f/${form.body.form.slug}`), h.env, {
    waitUntil() {},
    passThroughOnException() {},
  })
  assert.equal(page.status, 200)
  assertSecurityHeaders(page.headers, 'lead form page', { embeddable: true })

  // Everything else refuses framing, including the API and the SPA.
  const api = await h.request('/me')
  assert.match(api.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
})

test('the CSP lets the project auth domain host the sign-in popup frame', async () => {
  // `signInWithPopup` runs its handshake in a hidden iframe served from
  // `<project>.firebaseapp.com`. If `frame-src` does not allow it the frame is
  // blocked and the SDK reports the popup as closed by the user.
  const { TEST_PROJECT_ID } = await import('./support/token.mjs')
  const h = await createHarness()
  const csp = (await h.request('/me', { token: null })).headers.get('content-security-policy') ?? ''
  const frameSrc = /frame-src ([^;]+)/.exec(csp)?.[1] ?? ''
  assert.ok(
    frameSrc.includes(`https://${TEST_PROJECT_ID}.firebaseapp.com`),
    `frame-src allows the auth domain (got: ${frameSrc})`,
  )
  assert.ok(frameSrc.includes('https://accounts.google.com'), 'frame-src still allows Google sign-in')
})

test('HSTS is sent whenever the request arrived over https', async () => {
  const h = await createHarness()
  const secure = await h.request('/me', { headers: { 'x-forwarded-proto': 'https' } })
  assertSecurityHeaders(secure.headers, 'https request', { secure: true })

  // Plain http (a local dev request) has no HSTS: browsers ignore it there.
  const plain = await h.request('/me', { headers: { 'x-forwarded-proto': 'http' } })
  assert.equal(plain.headers.get('strict-transport-security'), null)
})

test('rate limits: mutate, search, overview and upload each stop at their limit and name Retry-After', async () => {
  const h = await createHarness()
  const me = await h.me()

  // overview: 60/min
  for (let i = 1; i <= 60; i += 1) assert.equal((await h.request('/overview', { headers: { 'x-forwarded-for': IP } })).status, 200, `overview ${i}`)
  const overview = await h.request('/overview', { headers: { 'x-forwarded-for': IP } })
  assert.equal(overview.status, 429)
  assert.equal(overview.body.error, 'rate_limited')
  assert.equal(overview.headers.get('x-ratelimit-limit'), '60')
  assert.ok(Number(overview.headers.get('retry-after')) > 0)

  // Retrying the refusal must not keep bumping the D1 counter.
  for (let i = 0; i < 3; i += 1) assert.equal((await h.request('/overview', { headers: { 'x-forwarded-for': IP } })).status, 429)
  const overviewCount = h.db.sqlite
    .prepare(`SELECT count FROM rate_limits WHERE workspace_id = ? AND bucket = 'overview'`)
    .get(me.workspace.id).count
  assert.equal(overviewCount, 61, 'refused retries are answered from memory, not counted again')

  // search: 120/min
  for (let i = 1; i <= 120; i += 1) assert.equal((await h.request('/search?q=a')).status, 200, `search ${i}`)
  const search = await h.request('/search?q=a')
  assert.equal(search.status, 429)
  assert.equal(search.headers.get('x-ratelimit-limit'), '120')

  // upload: 30/min
  const contactId = (await h.request('/contacts', { method: 'POST', json: { firstName: 'RateHost' } })).body.contact.id
  for (let i = 1; i <= 30; i += 1) {
    const response = await h.upload('/files', { bytes: pngBytes(), name: `r${i}.png`, type: 'image/png', fields: { contactId } })
    assert.equal(response.status, 201, `upload ${i}`)
  }
  const upload = await h.upload('/files', { bytes: pngBytes(), name: 'over.png', type: 'image/png', fields: { contactId } })
  assert.equal(upload.status, 429)
  assert.equal(upload.headers.get('x-ratelimit-limit'), '30')

  // mutate: 300/min (the contact above counts once)
  let lastStatus = 0
  for (let i = 1; i <= 299; i += 1) {
    const response = await h.request('/contacts', { method: 'POST', json: { firstName: `Bulk${i}` } })
    lastStatus = response.status
    if (response.status === 429) {
      assert.ok(i > 0)
      break
    }
  }
  const mutate = await h.request('/contacts', { method: 'POST', json: { firstName: 'Over the line' } })
  assert.equal(mutate.status, 429, `the mutation limit is enforced (last allowed was ${lastStatus})`)
  assert.equal(mutate.headers.get('x-ratelimit-limit'), '300')

  // The counters are workspace-scoped and sit on a whole-minute window.
  const counters = h.db.sqlite.prepare(`SELECT workspace_id, bucket, window_start FROM rate_limits WHERE workspace_id = ?`).all(me.workspace.id)
  assert.ok(counters.length >= 4)
  for (const row of counters) {
    assert.equal(row.workspace_id, me.workspace.id)
    assert.equal(row.window_start % 60_000, 0, `${row.bucket}: the window start is aligned to the minute`)
  }
})

test('public form submissions are limited to 20 a minute per client address', async () => {
  const h = await createHarness()
  const owner = { uid: 'forms-owner', email: 'forms@example.test', name: 'Forms' }
  h.actAs(owner)
  const me = await h.me()
  const form = await h.request('/lead-forms', { method: 'POST', json: { name: 'Public form' } })
  assert.equal(form.status, 201)
  const slug = form.body.form.slug
  const formRows = () => h.db.sqlite.prepare(`SELECT workspace_id, user_id, count FROM rate_limits WHERE bucket = 'form'`).all()

  for (let i = 1; i <= 20; i += 1) {
    const response = await h.request(`/public/forms/${slug}`, {
      method: 'POST',
      token: null,
      headers: { 'x-forwarded-for': IP },
      json: { name: `Lead ${i}`, email: `lead${i}@example.test` },
    })
    assert.equal(response.status, 200, `submission ${i}: ${JSON.stringify(response.body)}`)
  }
  const blocked = await h.request(`/public/forms/${slug}`, {
    method: 'POST',
    token: null,
    headers: { 'x-forwarded-for': IP },
    json: { name: 'Lead 21', email: 'lead21@example.test' },
  })
  assert.equal(blocked.status, 429)
  assert.equal(blocked.body.error, 'rate_limited')
  assert.ok(Number(blocked.headers.get('retry-after')) > 0)

  // Submissions under the limit are counted in memory; only crossing it writes.
  const stored = formRows()
  assert.equal(stored.length, 1, 'a throttled window persists exactly one row')
  assert.equal(stored[0].count, 21)
  assert.equal(stored[0].workspace_id, me.workspace.id)
  assert.match(stored[0].user_id, /^ip:/, 'the public form key is the address, not a user id')
  assert.equal(
    (await h.request(`/public/forms/${slug}`, { method: 'POST', token: null, headers: { 'x-forwarded-for': IP }, json: { name: 'Lead 22' } })).status,
    429,
  )
  assert.deepEqual(formRows(), stored, 'a refused submission does not write to D1')

  // A different address is unaffected.
  const other = await h.request(`/public/forms/${slug}`, {
    method: 'POST',
    token: null,
    headers: { 'x-forwarded-for': '203.0.113.78' },
    json: { name: 'Other Lead', email: 'other@example.test' },
  })
  assert.equal(other.status, 200)
})
