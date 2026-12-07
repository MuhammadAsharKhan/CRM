import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createCompany, createContact, mark } from './support.mjs'

after(cleanup)

test('companies: create, read, update, delete', async () => {
  const name = mark('Acme')
  const created = await api('/companies', { method: 'POST', json: { name, industry: 'Software', size: '10 to 50' } })
  assert.equal(created.status, 201)
  const id = created.body.company.id
  assert.equal(created.body.company.name, name)
  assert.equal(created.body.company.industry, 'Software')

  const detail = await api(`/companies/${id}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.company.id, id)

  const listed = await api(`/companies?q=${encodeURIComponent(name)}`)
  assert.equal(listed.body.total, 1)
  assert.equal(listed.body.items[0].id, id)

  const updated = await api(`/companies/${id}`, { method: 'PATCH', json: { industry: 'Fintech' } })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.company.industry, 'Fintech')
  assert.equal(updated.body.company.name, name, 'unsent fields are kept')

  const deleted = await api(`/companies/${id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  assert.equal((await api(`/companies/${id}`)).status, 404)
})

test('contacts: create, read, update, delete', async () => {
  const companyId = await createCompany()
  const first = mark('Ada')
  const created = await api('/contacts', {
    method: 'POST',
    json: { firstName: first, lastName: 'Lovelace', email: 'ada@example.com', companyId, status: 'active' },
  })
  assert.equal(created.status, 201)
  const id = created.body.contact.id
  assert.equal(created.body.contact.email, 'ada@example.com')
  assert.equal(created.body.contact.companyId, companyId)

  const detail = await api(`/contacts/${id}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.contact.firstName, first)
  assert.ok(detail.body.activities.length >= 1, 'creation is logged as activity')

  const updated = await api(`/contacts/${id}`, { method: 'PATCH', json: { status: 'customer', title: 'Countess' } })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.contact.status, 'customer')
  assert.equal(updated.body.contact.title, 'Countess')

  assert.equal((await api(`/contacts/${id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await api(`/contacts/${id}`)).status, 404)
})

test('deals: create, read, update, delete', async () => {
  const companyId = await createCompany()
  const contactId = await createContact({ companyId })
  const created = await api('/deals', {
    method: 'POST',
    json: { title: mark('Renewal'), value: 12500.4, stage: 'qualified', companyId, contactId, closeDate: '2026-12-01' },
  })
  assert.equal(created.status, 201)
  const deal = created.body.deal
  assert.equal(deal.value, 12500, 'money is stored as whole units')
  assert.equal(deal.stage, 'qualified')
  assert.equal(deal.companyName !== undefined, true)

  const detail = await api(`/deals/${deal.id}`)
  assert.equal(detail.status, 200)
  assert.equal(detail.body.deal.id, deal.id)

  const moved = await api(`/deals/${deal.id}`, { method: 'PATCH', json: { stage: 'proposal', value: 13000 } })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.deal.stage, 'proposal')
  assert.equal(moved.body.deal.value, 13000)

  assert.equal((await api(`/deals/${deal.id}`, { method: 'DELETE' })).status, 200)
  assert.equal((await api(`/deals/${deal.id}`)).status, 404)
})

test('tasks: create, complete, uncomplete, delete', async () => {
  const contactId = await createContact()
  const dueAt = Date.UTC(2026, 11, 1, 9, 0, 0)
  const created = await api('/tasks', { method: 'POST', json: { title: mark('Call back'), dueAt, contactId } })
  assert.equal(created.status, 201)
  assert.equal(created.body.task.dueAt, dueAt)
  assert.equal(created.body.task.contactId, contactId)

  const done = await api(`/tasks/${created.body.task.id}`, { method: 'PATCH', json: { done: true } })
  assert.equal(done.status, 200)
  assert.ok(done.body.task.doneAt, 'completing sets doneAt')

  const reopened = await api(`/tasks/${created.body.task.id}`, { method: 'PATCH', json: { done: false } })
  assert.equal(reopened.body.task.doneAt, null)

  assert.equal((await api(`/tasks/${created.body.task.id}`, { method: 'DELETE' })).status, 200)
})

test('activities: create a note, read it back, delete it', async () => {
  const contactId = await createContact()
  const body = mark('Spoke about pricing')
  const created = await api('/activities', { method: 'POST', json: { kind: 'call', body, contactId } })
  assert.equal(created.status, 201)
  const activityId = created.body.activity.id

  const detail = await api(`/contacts/${contactId}`)
  const found = detail.body.activities.find((activity) => activity.id === activityId)
  assert.ok(found, 'the note appears on the contact timeline')
  assert.equal(found.body, body)

  assert.equal((await api(`/activities/${activityId}`, { method: 'DELETE' })).status, 200)
  const after = await api(`/contacts/${contactId}`)
  assert.equal(after.body.activities.some((activity) => activity.id === activityId), false)
})

test('deletes are idempotent: removing a missing record still succeeds', async () => {
  assert.equal((await api('/tasks/does-not-exist', { method: 'DELETE' })).status, 200)
  assert.equal((await api('/contacts/does-not-exist', { method: 'DELETE' })).status, 200)
})
