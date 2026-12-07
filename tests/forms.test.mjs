// Web-to-lead forms: public page and endpoint, honeypot, rate limit, inactive
// forms, and workspace isolation.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness, ORIGIN } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('web-to-lead forms', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()
  const ip = (value) => ({ 'cf-connecting-ip': value })

  const created = await h.request('/lead-forms', {
    method: 'POST',
    json: { name: 'Contact us', createDeal: true },
  })

  test('a form is created with a slug, default fields and an embeddable page', async () => {
    assert.equal(created.status, 201)
    assert.equal(created.body.form.slug, 'contact-us')
    assert.equal(created.body.form.active, true)
    assert.equal(created.body.form.createDeal, true)
    assert.deepEqual(
      created.body.form.fields.map((field) => field.key),
      ['name', 'email', 'message'],
    )

    const page = await h.worker.fetch(new Request(`${ORIGIN}/f/contact-us`), h.env, {
      waitUntil() {},
      passThroughOnException() {},
    })
    assert.equal(page.status, 200)
    const html = await page.text()
    assert.match(html, /Contact us/)
    assert.match(html, /name="email"/)
    assert.match(html, /company_website/, 'the honeypot input is rendered')
    assert.equal(page.headers.get('x-frame-options'), null, 'the page may be embedded')
  })

  test('a valid submission creates a contact and a deal without a token', async () => {
    const response = await h.request('/public/forms/contact-us', {
      method: 'POST',
      token: null,
      json: { name: 'Ada Lovelace', email: 'ada@example.test', message: 'Hello' },
      headers: ip('203.0.113.10'),
    })
    assert.equal(response.status, 200)
    assert.ok(response.body.contactId)

    const contacts = await h.request('/contacts?q=ada@example.test')
    const contact = contacts.body.items.find((item) => item.email === 'ada@example.test')
    assert.ok(contact, 'the lead became a contact')
    assert.equal(contact.status, 'lead')

    const deals = await h.request('/deals?view=list')
    assert.ok(deals.body.items.some((deal) => deal.title.startsWith('Ada Lovelace')))

    const submissions = await h.request(`/lead-forms/${created.body.form.id}/submissions`)
    assert.equal(submissions.body.items.length, 1)
    assert.equal(submissions.body.items[0].contactId, contact.id)
    assert.equal(submissions.body.items[0].payload.email, 'ada@example.test')
  })

  test('a filled honeypot is answered but writes nothing', async () => {
    const before = (await h.request('/contacts')).body.total
    const response = await h.request('/public/forms/contact-us', {
      method: 'POST',
      token: null,
      json: { name: 'Bot', email: 'bot@example.test', company_website: 'http://spam.example' },
      headers: ip('203.0.113.11'),
    })
    assert.equal(response.status, 200)
    const after = (await h.request('/contacts')).body.total
    assert.equal(after, before, 'no contact was created')
  })

  test('missing required fields are refused', async () => {
    const response = await h.request('/public/forms/contact-us', {
      method: 'POST',
      token: null,
      json: { name: 'No email' },
      headers: ip('203.0.113.12'),
    })
    assert.equal(response.status, 400)
    assert.equal(response.body.error, 'validation_error')
  })

  test('the rate limit answers 429 after twenty submissions from one address', async () => {
    const headers = ip('203.0.113.99')
    let limited = null
    for (let i = 0; i < 22; i++) {
      const response = await h.request('/public/forms/contact-us', {
        method: 'POST',
        token: null,
        json: { name: `Burst ${i}`, email: `burst${i}@example.test` },
        headers,
      })
      if (response.status === 429) {
        limited = response
        break
      }
    }
    assert.ok(limited, 'one of the submissions was rate limited')
    assert.equal(limited.body.error, 'rate_limited')
  })

  test('an inactive form is 404 for both the page and the endpoint', async () => {
    const off = await h.request(`/lead-forms/${created.body.form.id}`, { method: 'PATCH', json: { active: false } })
    assert.equal(off.status, 200)
    assert.equal(off.body.form.active, false)

    const page = await h.worker.fetch(new Request(`${ORIGIN}/f/contact-us`), h.env, {
      waitUntil() {},
      passThroughOnException() {},
    })
    assert.equal(page.status, 404)

    const submit = await h.request('/public/forms/contact-us', {
      method: 'POST',
      token: null,
      json: { name: 'Late', email: 'late@example.test' },
      headers: ip('203.0.113.20'),
    })
    assert.equal(submit.status, 404)

    await h.request(`/lead-forms/${created.body.form.id}`, { method: 'PATCH', json: { active: true } })
  })

  test('a workspace cannot see another workspace’s forms', async () => {
    h.actAs(other)
    const list = await h.request('/lead-forms')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.items, [])

    const foreign = await h.request(`/lead-forms/${created.body.form.id}/submissions`)
    assert.equal(foreign.status, 404)

    // The public endpoint still works for the owning workspace: the slug names it.
    const submit = await h.request('/public/forms/contact-us', {
      method: 'POST',
      token: null,
      json: { name: 'Visitor', email: 'visitor@example.test' },
      headers: ip('203.0.113.30'),
    })
    assert.equal(submit.status, 200)
  })

  test('the form address is unique', async () => {
    h.actAs(owner)
    const clash = await h.request('/lead-forms', { method: 'POST', json: { name: 'Contact us' } })
    assert.equal(clash.status, 400)
    assert.ok(clash.body.fields.slug)
  })
})
