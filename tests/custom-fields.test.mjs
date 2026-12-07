// Custom fields: definitions are owner/admin settings, values are validated
// against them, unknown keys are refused, and nothing crosses workspaces.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('custom fields', async () => {
  const h = await createHarness()
  const other = userFixture()

  test('a definition is created once and validated', async () => {
    const created = await h.request('/custom-fields', {
      method: 'POST',
      json: { entityType: 'contact', label: 'Plan', type: 'select', options: ['Gold', 'Silver'], required: true },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.field.key, 'plan')
    assert.deepEqual(created.body.field.options, ['Gold', 'Silver'])

    const duplicate = await h.request('/custom-fields', {
      method: 'POST',
      json: { entityType: 'contact', label: 'Plan', type: 'text' },
    })
    assert.equal(duplicate.status, 400)
    assert.match(duplicate.body.message, /already exists/)

    const noOptions = await h.request('/custom-fields', { method: 'POST', json: { entityType: 'company', label: 'Tier', type: 'select' } })
    assert.equal(noOptions.status, 400)
    assert.ok(noOptions.body.fields.options)
  })

  test('a record stores values and the detail response carries the definitions', async () => {
    const created = await h.request('/contacts', {
      method: 'POST',
      json: { firstName: 'Ada', lastName: 'Lovelace', customData: { plan: 'Gold' } },
    })
    assert.equal(created.status, 201)
    assert.deepEqual(created.body.contact.customData, { plan: 'Gold' })

    const detail = await h.request(`/contacts/${created.body.contact.id}`)
    assert.equal(detail.status, 200)
    assert.equal(detail.body.customFields[0].key, 'plan')
    assert.deepEqual(detail.body.contact.customData, { plan: 'Gold' })

    const patched = await h.request(`/contacts/${created.body.contact.id}`, { method: 'PATCH', json: { customData: { plan: 'Silver' } } })
    assert.equal(patched.status, 200)
    assert.deepEqual(patched.body.contact.customData, { plan: 'Silver' })
  })

  test('invalid values, missing required values and unknown keys are rejected', async () => {
    const wrongOption = await h.request('/contacts', { method: 'POST', json: { firstName: 'Grace', customData: { plan: 'Platinum' } } })
    assert.equal(wrongOption.status, 400)
    assert.ok(wrongOption.body.fields.plan)

    const required = await h.request('/contacts', { method: 'POST', json: { firstName: 'Grace' } })
    assert.equal(required.status, 400)
    assert.equal(required.body.fields.plan, 'Required.')

    const unknown = await h.request('/contacts', { method: 'POST', json: { firstName: 'Grace', customData: { plan: 'Gold', nope: 'x' } } })
    assert.equal(unknown.status, 400)
    assert.ok(unknown.body.fields.nope)
  })

  test('a number field refuses text', async () => {
    await h.request('/custom-fields', { method: 'POST', json: { entityType: 'company', label: 'Headcount', type: 'number' } })
    const company = await h.request('/companies', { method: 'POST', json: { name: 'Acme', customData: { headcount: 'many' } } })
    assert.equal(company.status, 400)
    assert.ok(company.body.fields.headcount)

    const ok = await h.request('/companies', { method: 'POST', json: { name: 'Acme', customData: { headcount: '42' } } })
    assert.equal(ok.status, 201)
    assert.equal(ok.body.company.customData.headcount, 42)
  })

  test('a list filter narrows by a defined key', async () => {
    const red = await h.request('/contacts', { method: 'POST', json: { firstName: 'Red', customData: { plan: 'Gold' } } })
    await h.request('/contacts', { method: 'POST', json: { firstName: 'Blue', customData: { plan: 'Silver' } } })
    const filtered = await h.request('/contacts?cf.plan=Gold')
    assert.equal(filtered.status, 200)
    assert.ok(filtered.body.items.some((contact) => contact.id === red.body.contact.id))
    assert.ok(filtered.body.items.every((contact) => contact.customData.plan === 'Gold'))
  })

  test('only owners and admins may change definitions', async () => {
    h.setRole('member')
    const denied = await h.request('/custom-fields', { method: 'POST', json: { entityType: 'deal', label: 'Source', type: 'text' } })
    assert.equal(denied.status, 403)
    h.setRole('owner')
  })

  test('another workspace cannot see the definitions or use the key', async () => {
    h.actAs(other)
    const list = await h.request('/custom-fields')
    assert.equal(list.status, 200)
    assert.deepEqual(list.body.items, [])

    const attempt = await h.request('/contacts', { method: 'POST', json: { firstName: 'Outsider', customData: { plan: 'Gold' } } })
    assert.equal(attempt.status, 400)
    assert.ok(attempt.body.fields.plan)

    const isolated = await h.request('/contacts', { method: 'POST', json: { firstName: 'Outsider' } })
    assert.equal(isolated.status, 201)
  })
})
