// Public share links: the token is the credential, the payload is redacted, and
// expiry or revocation closes the door.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness, ORIGIN } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const DAY = 86_400_000
const ctx = { waitUntil() {}, passThroughOnException() {} }

describe('public share links', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  const company = (await h.request('/companies', { method: 'POST', json: { name: 'Shared Co', domain: 'shared.example', industry: 'Software' } })).body.company
  const contact = (
    await h.request('/contacts', {
      method: 'POST',
      json: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@private.example', phone: '+1 555 0100', companyId: company.id, title: 'CTO' },
    })
  ).body.contact
  const deal = (
    await h.request('/deals', { method: 'POST', json: { title: 'Shared deal', value: 42000, companyId: company.id, contactId: contact.id, nextStep: 'Call back' } })
  ).body.deal
  await h.request('/activities', { method: 'POST', json: { kind: 'note', body: 'INTERNAL: they are unhappy about pricing', dealId: deal.id, contactId: contact.id } })

  let dealToken
  let dealLinkId

  test('a deal link renders a redacted payload', async () => {
    const created = await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: deal.id, ttlDays: 7 } })
    assert.equal(created.status, 201)
    assert.match(created.body.url, /^\/s\/[A-Za-z0-9_-]{20,}$/)
    dealToken = created.body.link.token
    dealLinkId = created.body.link.id
    assert.ok(dealToken)
    assert.equal(created.body.link.entityLabel, 'Shared deal')

    const publicResponse = await h.request(`/public/share/${dealToken}`, { token: null })
    assert.equal(publicResponse.status, 200)
    assert.equal(publicResponse.body.deal.title, 'Shared deal')
    assert.equal(publicResponse.body.deal.value, 42000)
    assert.equal(publicResponse.body.deal.contactName, 'Ada Lovelace')
    assert.equal(publicResponse.body.deal.companyName, 'Shared Co')

    const raw = JSON.stringify(publicResponse.body)
    assert.ok(!raw.includes('ada@private.example'), 'no email address')
    assert.ok(!raw.includes('555 0100'), 'no phone number')
    assert.ok(!raw.toLowerCase().includes('internal'), 'no internal notes')
    assert.ok(!raw.includes('@'), 'no addresses at all')
  })

  test('the link opens as an HTML page in a browser', async () => {
    const response = await h.app.fetch(new Request(`${ORIGIN}/s/${dealToken}`), h.env, ctx)
    assert.equal(response.status, 200)
    assert.match(response.headers.get('content-type') ?? '', /text\/html/)
    assert.equal(response.headers.get('x-robots-tag'), 'noindex, nofollow')
    const html = await response.text()
    assert.match(html, /Shared deal/)
    assert.ok(!html.includes('ada@private.example'))
    assert.ok(!html.includes('INTERNAL'))
  })

  test('a revoked link is gone', async () => {
    const revoked = await h.request(`/share-links/${dealLinkId}`, { method: 'DELETE' })
    assert.equal(revoked.status, 200)
    assert.equal((await h.request(`/public/share/${dealToken}`, { token: null })).status, 404)
    assert.equal((await h.app.fetch(new Request(`${ORIGIN}/s/${dealToken}`), h.env, ctx)).status, 404)
  })

  test('an expired link is gone', async () => {
    const created = await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: deal.id, ttlDays: 1 } })
    const token = created.body.link.token
    h.db.sqlite.prepare('UPDATE share_links SET expires_at = ? WHERE id = ?').run(Date.now() - DAY, created.body.link.id)
    assert.equal((await h.request(`/public/share/${token}`, { token: null })).status, 404)
  })

  test('a company link lists names but never contact details', async () => {
    const created = await h.request('/share-links', { method: 'POST', json: { entityType: 'company', entityId: company.id, ttlDays: 3 } })
    assert.equal(created.status, 201)
    const payload = (await h.request(`/public/share/${created.body.link.token}`, { token: null })).body
    assert.equal(payload.company.name, 'Shared Co')
    assert.equal(payload.company.openDeals.length, 1)
    assert.equal(payload.company.contacts[0].name, 'Ada Lovelace')
    assert.equal(payload.company.contacts[0].title, 'CTO')
    assert.ok(!JSON.stringify(payload).includes('ada@private.example'))
  })

  test('bad tokens and foreign records are refused', async () => {
    assert.equal((await h.request('/public/share/not-a-real-token', { token: null })).status, 404)

    h.setRole('member')
    assert.equal((await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: deal.id, ttlDays: 3 } })).status, 403)
    h.setRole('owner')

    assert.equal((await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: 'deal-nope', ttlDays: 3 } })).status, 404)

    h.actAs(other)
    const foreign = await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: deal.id, ttlDays: 3 } })
    assert.equal(foreign.status, 404, 'another workspace cannot share this deal')
    assert.deepEqual((await h.request('/share-links')).body.items, [])
    h.actAs(owner)
  })

  test('the settings list shows live and revoked links', async () => {
    const items = (await h.request('/share-links')).body.items
    assert.ok(items.length >= 2)
    assert.ok(items.some((link) => link.revokedAt !== null))
    assert.ok(items.every((link) => link.token === undefined), 'the raw token is never listed')
  })
})
