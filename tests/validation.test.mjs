import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createCompany, createContact, createDeal, mark, track } from './support.mjs'

after(cleanup)

const invalid = async (path, payload, field, method = 'POST') => {
  const result = await api(path, { method, json: payload })
  assert.equal(result.status, 400, `${path} should reject ${JSON.stringify(payload)}`)
  assert.equal(result.body.error, 'validation_error')
  if (field) assert.ok(result.body.fields?.[field], `expected a message for ${field}`)
  return result
}

test('required fields are required', async () => {
  await invalid('/contacts', {}, 'firstName')
  await invalid('/companies', {}, 'name')
  await invalid('/deals', {}, 'title')
  await invalid('/tasks', {}, 'title')
  await invalid('/activities', { body: '' }, 'body')
})

test('length limits are enforced, not truncated', async () => {
  await invalid('/contacts', { firstName: 'x'.repeat(81) }, 'firstName')
  await invalid('/companies', { name: 'x'.repeat(121) }, 'name')
  await invalid('/deals', { title: 'x'.repeat(121), value: 1 }, 'title')
  await invalid('/tasks', { title: 'x'.repeat(161) }, 'title')
  await invalid('/activities', { body: 'x'.repeat(2001) }, 'body')
  await invalid('/workspace', { name: 'x'.repeat(61) }, 'name', 'PATCH')
})

test('emails, enums and dates are validated', async () => {
  const contactId = await createContact()
  await invalid('/contacts', { firstName: 'Bad', email: 'not-an-email' }, 'email')
  await invalid('/contacts', { firstName: 'Bad', status: 'vip' }, 'status')
  await invalid('/companies', { name: 'Bad Co', size: 'huge' }, 'size')
  await invalid('/deals', { title: 'Bad', stage: 'maybe', value: 1 }, 'stage')
  await invalid('/deals', { title: 'Bad', closeDate: '13/01/2026', value: 1 }, 'closeDate')
  await invalid('/tasks', { title: 'Bad', dueAt: 'soon' }, 'dueAt')
  await invalid('/activities', { body: 'Note', kind: 'sms', contactId }, 'kind')
  await invalid('/contacts', { firstName: 'Bad', companyId: 'x'.repeat(65) }, 'companyId')
})

test('numbers are bounded', async () => {
  await invalid('/deals', { title: 'Bad', value: -1 }, 'value')
  await invalid('/deals', { title: 'Bad', value: 1_000_000_001 }, 'value')
})

test('malformed JSON is a 400, not a 500', async () => {
  const result = await api('/contacts', { method: 'POST', body: '{not json', headers: { 'content-type': 'application/json' } })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'invalid_json')
})

test('protected fields cannot be mass-assigned', async () => {
  const result = await api('/contacts', {
    method: 'POST',
    json: { firstName: 'Mass', id: 'hacked', owner_sub: 'attacker', createdAt: 1, lastActivityAt: 0, hue: 7 },
  })
  assert.equal(result.status, 201)
  const contact = result.body.contact
  track('contacts', contact.id)
  assert.notEqual(contact.id, 'hacked')
  assert.match(contact.id, /^[0-9a-f-]{36}$/)
  assert.ok(contact.createdAt > 0, 'the server set the timestamp')
  assert.equal(contact.ownerSub, undefined, 'owner is not part of the payload')
})

test('updates keep unsent fields and reject empty required ones', async () => {
  const contactId = await createContact({ lastName: 'Keep' })
  const updated = await api(`/contacts/${contactId}`, { method: 'PATCH', json: { title: 'CTO' } })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.contact.lastName, 'Keep')

  const blanked = await api(`/contacts/${contactId}`, { method: 'PATCH', json: { firstName: '' } })
  assert.equal(blanked.status, 400)
  assert.equal(blanked.body.error, 'validation_error')
})

test('idempotent creates replay instead of duplicating', async () => {
  const key = mark('idem')
  const first = await api('/contacts', { method: 'POST', json: { firstName: 'Replay' }, headers: { 'Idempotency-Key': key } })
  assert.equal(first.status, 201)
  track('contacts', first.body.contact.id)

  const second = await api('/contacts', { method: 'POST', json: { firstName: 'Replay' }, headers: { 'Idempotency-Key': key } })
  assert.equal(second.status, 201)
  assert.equal(second.body.contact.id, first.body.contact.id, 'same record, not a duplicate')
  assert.equal(second.headers.get('idempotency-replayed'), 'true')

  const listed = await api('/contacts?q=Replay')
  assert.equal(listed.body.total, 1)
})

test('a malformed idempotency key is rejected', async () => {
  const result = await api('/contacts', { method: 'POST', json: { firstName: 'Bad key' }, headers: { 'Idempotency-Key': 'short' } })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'validation_error')
})

test('a company and a deal accept boundary values', async () => {
  const companyId = await createCompany({ name: 'x'.repeat(120) })
  assert.equal(companyId.length > 0, true)
  const dealId = await createDeal({ title: 'x'.repeat(120), value: 1_000_000_000, closeDate: '2026-12-31' })
  const deal = await api(`/deals/${dealId}`)
  assert.equal(deal.body.deal.value, 1_000_000_000)
})
