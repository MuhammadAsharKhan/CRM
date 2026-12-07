import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createCompany, createContact, createDeal, createTask, track } from './support.mjs'

after(cleanup)

test('deleting a contact keeps its deals and unlinks them', async () => {
  const companyId = await createCompany()
  const contactId = await createContact({ companyId })
  const dealId = await createDeal({ companyId, contactId })
  const taskId = await createTask({ contactId })

  assert.equal((await api(`/contacts/${contactId}`, { method: 'DELETE' })).status, 200)

  const deal = await api(`/deals/${dealId}`)
  assert.equal(deal.status, 200, 'the deal survives')
  assert.equal(deal.body.deal.contactId, null, 'the contact link is cleared')
  assert.equal(deal.body.deal.companyId, companyId, 'the company link is untouched')

  const tasks = await api(`/tasks?contactId=${contactId}`)
  assert.equal(tasks.body.total, 0)
  const task = await api(`/tasks?q=&status=all&pageSize=100`)
  assert.ok(task.body.items.every((row) => row.contactId !== contactId))

  assert.equal((await api(`/deals?deal=${dealId}`)).status, 200)
  void taskId
})

test('deleting a company unlinks contacts, deals and activity', async () => {
  const companyId = await createCompany()
  const contactId = await createContact({ companyId })
  const dealId = await createDeal({ companyId })

  assert.equal((await api(`/companies/${companyId}`, { method: 'DELETE' })).status, 200)

  const contact = await api(`/contacts/${contactId}`)
  assert.equal(contact.status, 200)
  assert.equal(contact.body.contact.companyId, null)
  assert.equal(contact.body.contact.companyName, null)

  const deal = await api(`/deals/${dealId}`)
  assert.equal(deal.status, 200)
  assert.equal(deal.body.deal.companyId, null)

  assert.equal((await api(`/companies/${companyId}`)).status, 404)
})

test('a deal can be moved between companies and contacts', async () => {
  const first = await createCompany()
  const second = await createCompany()
  const contactId = await createContact({ companyId: first })
  const dealId = await createDeal({ companyId: first, contactId })

  const moved = await api(`/deals/${dealId}`, { method: 'PATCH', json: { companyId: second, contactId: null } })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.deal.companyId, second)
  assert.equal(moved.body.deal.contactId, null)
})

test('deleting a company does not touch another company’s records', async () => {
  const keep = await createCompany()
  const drop = await createCompany()
  const keepContact = await createContact({ companyId: keep })
  await createContact({ companyId: drop })

  await api(`/companies/${drop}`, { method: 'DELETE' })

  const contact = await api(`/contacts/${keepContact}`)
  assert.equal(contact.body.contact.companyId, keep)
})

test('a task linked to a deal survives the deal being deleted', async () => {
  const dealId = await createDeal()
  const taskId = await createTask({ dealId })

  await api(`/deals/${dealId}`, { method: 'DELETE' })

  const tasks = await api('/tasks?pageSize=100')
  const task = tasks.body.items.find((row) => row.id === taskId)
  assert.ok(task, 'the task still exists')
  assert.equal(task.dealId, null)
  void track
})
