// End-to-end ownership: the real Worker against real SQLite, so tests can check
// both the HTTP answer and what actually landed in the database.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness, pngBytes } from './support/worker.mjs'

const RECORD_TABLES = ['companies', 'contacts', 'deals', 'activities', 'tasks', 'files']
const ATTRIBUTION = {
  companies: 'created_by',
  contacts: 'created_by',
  deals: 'created_by',
  tasks: 'created_by',
  activities: 'actor_id',
  files: 'uploaded_by',
}

const sqlId = (h, statement, ...params) => h.db.sqlite.prepare(statement).run(...params)
const count = (h, statement, ...params) => h.db.sqlite.prepare(statement).get(...params).n

test('one of every record type is created, and nothing lands without a workspace', async () => {
  const h = await createHarness()
  const me = await h.me()
  const workspaceId = me.workspace.id
  assert.match(workspaceId, /^ws-/)

  const company = await h.request('/companies', { method: 'POST', json: { name: 'Ownership Co', domain: 'ownership.test' } })
  assert.equal(company.status, 201, JSON.stringify(company.body))
  const contact = await h.request('/contacts', {
    method: 'POST',
    json: { firstName: 'Own', lastName: 'Person', companyId: company.body.company.id },
  })
  assert.equal(contact.status, 201, JSON.stringify(contact.body))
  const deal = await h.request('/deals', {
    method: 'POST',
    json: { title: 'Ownership deal', value: 1500, companyId: company.body.company.id, contactId: contact.body.contact.id },
  })
  assert.equal(deal.status, 201, JSON.stringify(deal.body))
  const task = await h.request('/tasks', { method: 'POST', json: { title: 'Ownership task', contactId: contact.body.contact.id } })
  assert.equal(task.status, 201, JSON.stringify(task.body))
  const activity = await h.request('/activities', {
    method: 'POST',
    json: { kind: 'note', body: 'Ownership note', contactId: contact.body.contact.id },
  })
  assert.equal(activity.status, 201, JSON.stringify(activity.body))
  const file = await h.upload('/files', {
    bytes: pngBytes(),
    name: 'ownership.png',
    type: 'image/png',
    fields: { contactId: contact.body.contact.id },
  })
  assert.equal(file.status, 201, JSON.stringify(file.body))

  for (const table of RECORD_TABLES) {
    const unowned = count(h, `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id IS NULL`)
    assert.equal(unowned, 0, `${table}: ${unowned} row(s) without a workspace_id`)
    const wrong = count(h, `SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id <> ?`, workspaceId)
    assert.equal(wrong, 0, `${table}: rows in another workspace`)
    const unattributed = count(h, `SELECT COUNT(*) AS n FROM ${table} WHERE ${ATTRIBUTION[table]} IS NULL`)
    assert.equal(unattributed, 0, `${table}: ${unattributed} row(s) without ${ATTRIBUTION[table]}`)
  }

  // The seeded sample data is owned too, not just the rows created above.
  assert.ok(count(h, 'SELECT COUNT(*) AS n FROM companies') > 8, 'sample data plus the new company')
  assert.equal(count(h, 'SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ?', workspaceId), count(h, 'SELECT COUNT(*) AS n FROM companies'))
})

test('a member may delete what they created or are assigned, and nothing else', async () => {
  const h = await createHarness()
  const me = await h.me()
  h.setRole('member')

  const own = await h.request('/contacts', { method: 'POST', json: { firstName: 'CreatedByMe' } })
  assert.equal(own.status, 201, JSON.stringify(own.body))
  const ownId = own.body.contact.id
  assert.equal((await h.request(`/contacts/${ownId}`, { method: 'DELETE' })).status, 200, 'creator may delete')

  sqlId(
    h,
    `INSERT INTO contacts (id, owner_sub, workspace_id, first_name, last_name, status, hue, last_activity_at, created_by, updated_by, created_at, updated_at)
     VALUES ('member-other', 'local-user', ?, 'SomeoneElse', '', 'lead', 12, 1, 'someone-else', 'someone-else', 1, 1)`,
    me.workspace.id,
  )
  const denied = await h.request('/contacts/member-other', { method: 'DELETE' })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'forbidden')
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM contacts WHERE id = 'member-other'`), 1, 'the record survives')

  sqlId(
    h,
    `INSERT INTO contacts (id, owner_sub, workspace_id, first_name, last_name, status, hue, last_activity_at, created_by, updated_by, assignee_id, created_at, updated_at)
     VALUES ('member-assigned', 'local-user', ?, 'Assigned', '', 'lead', 13, 1, 'someone-else', 'someone-else', 'local-user', 1, 1)`,
    me.workspace.id,
  )
  assert.equal((await h.request('/contacts/member-assigned', { method: 'DELETE' })).status, 200, 'assignee may delete')
})

test('a member cannot delete a deal, task, company or file someone else owns', async () => {
  const h = await createHarness()
  const me = await h.me()
  h.setRole('member')
  const ws = me.workspace.id

  const company = await h.request('/companies', { method: 'POST', json: { name: 'NotMine Co' } })
  const companyId = company.body.company.id
  sqlId(h, `UPDATE companies SET created_by = 'someone-else' WHERE id = ?`, companyId)

  const deal = await h.request('/deals', { method: 'POST', json: { title: 'NotMine deal', companyId } })
  sqlId(h, `UPDATE deals SET created_by = 'someone-else' WHERE id = ?`, deal.body.deal.id)

  const task = await h.request('/tasks', { method: 'POST', json: { title: 'NotMine task' } })
  sqlId(h, `UPDATE tasks SET created_by = 'someone-else' WHERE id = ?`, task.body.task.id)

  const contact = await h.request('/contacts', { method: 'POST', json: { firstName: 'FileHost' } })
  const file = await h.upload('/files', {
    bytes: pngBytes(),
    name: 'not-mine.png',
    type: 'image/png',
    fields: { contactId: contact.body.contact.id },
  })
  sqlId(h, `UPDATE files SET uploaded_by = 'someone-else' WHERE id = ?`, file.body.file.id)

  assert.equal((await h.request(`/companies/${companyId}`, { method: 'DELETE' })).status, 403, 'company')
  assert.equal((await h.request(`/deals/${deal.body.deal.id}`, { method: 'DELETE' })).status, 403, 'deal')
  assert.equal((await h.request(`/tasks/${task.body.task.id}`, { method: 'DELETE' })).status, 403, 'task')
  assert.equal((await h.request(`/files/${file.body.file.id}`, { method: 'DELETE' })).status, 403, 'file')

  assert.equal(count(h, `SELECT COUNT(*) AS n FROM deals WHERE id = ?`, deal.body.deal.id), 1)
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM tasks WHERE id = ?`, task.body.task.id), 1)
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM companies WHERE id = ?`, companyId), 1)
  assert.equal(h.bucket.objects.size, 1, 'the file object was not removed')
  assert.ok(ws)
})

test('an owner and an admin may delete anything', async () => {
  const h = await createHarness()
  const me = await h.me()
  const created = await h.request('/contacts', { method: 'POST', json: { firstName: 'OwnedElsewhere' } })
  sqlId(h, `UPDATE contacts SET created_by = 'someone-else' WHERE id = ?`, created.body.contact.id)

  h.setRole('admin')
  assert.equal((await h.request(`/contacts/${created.body.contact.id}`, { method: 'DELETE' })).status, 200, 'admin')

  const second = await h.request('/contacts', { method: 'POST', json: { firstName: 'SecondHost' } })
  sqlId(h, `UPDATE contacts SET created_by = 'someone-else' WHERE id = ?`, second.body.contact.id)
  h.setRole('owner')
  assert.equal((await h.request(`/contacts/${second.body.contact.id}`, { method: 'DELETE' })).status, 200, 'owner')
  assert.ok(me.workspace.id)
})

test('a viewer may read but not write, and only the owner may wipe data', async () => {
  const h = await createHarness()
  await h.me()
  h.setRole('viewer')

  assert.equal((await h.request('/contacts')).status, 200, 'reads are allowed')
  const write = await h.request('/contacts', { method: 'POST', json: { firstName: 'ViewerWrite' } })
  assert.equal(write.status, 403)
  assert.equal(write.body.error, 'forbidden')

  h.setRole('admin')
  const adminReset = await h.request('/workspace/reset', { method: 'POST' })
  assert.equal(adminReset.status, 403, 'admins cannot restore sample data')
  const adminWipe = await h.request('/workspace/data', { method: 'DELETE' })
  assert.equal(adminWipe.status, 403, 'admins cannot clear the workspace')

  h.setRole('owner')
  assert.equal((await h.request('/workspace/reset', { method: 'POST' })).status, 200, 'the owner can')
})
