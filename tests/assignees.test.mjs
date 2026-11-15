// Assignees, attribution and member edit rights, against the real Worker.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'

const count = (h, statement, ...params) => h.db.sqlite.prepare(statement).get(...params).n
const one = (h, statement, ...params) => h.db.sqlite.prepare(statement).get(...params)

/** An active member of the caller's workspace, so they are a legal assignee. */
function addMember(h, workspaceId, userId = 'teammate', role = 'member') {
  const t = Date.now()
  h.db.sqlite
    .prepare(`INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`)
    .run(userId, `${userId}@example.test`, userId, t, t)
  h.db.sqlite
    .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?)`)
    .run(workspaceId, userId, role, t, t)
}

test('a record keeps the assignee it was created with, and reports attribution', async () => {
  const h = await createHarness()
  const me = await h.me()
  addMember(h, me.workspace.id)

  const contact = await h.request('/contacts', { method: 'POST', json: { firstName: 'Assigned', assigneeId: 'teammate' } })
  assert.equal(contact.status, 201, JSON.stringify(contact.body))
  assert.equal(contact.body.contact.assigneeId, 'teammate')
  assert.equal(contact.body.contact.createdBy, 'local-user')
  assert.equal(contact.body.contact.updatedBy, 'local-user')

  const stored = one(h, `SELECT assignee_id, created_by, updated_by FROM contacts WHERE id = ?`, contact.body.contact.id)
  assert.deepEqual({ ...stored }, { assignee_id: 'teammate', created_by: 'local-user', updated_by: 'local-user' })

  const patched = await h.request(`/contacts/${contact.body.contact.id}`, { method: 'PATCH', json: { title: 'CTO' } })
  assert.equal(patched.status, 200)
  assert.equal(patched.body.contact.updatedBy, 'local-user')
  assert.equal(patched.body.contact.createdBy, 'local-user', 'created_by never changes')
})

test('an assignee must be an active member of this workspace', async () => {
  const h = await createHarness()
  await h.me()

  const unknown = await h.request('/contacts', { method: 'POST', json: { firstName: 'Nope', assigneeId: 'stranger' } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.body.error, 'invalid_assignee')
  assert.ok(unknown.body.fields?.assigneeId)

  const foreign = await h.request('/deals', { method: 'POST', json: { title: 'Nope deal', assigneeId: 'stranger' } })
  assert.equal(foreign.body.error, 'invalid_assignee')

  assert.equal(count(h, `SELECT COUNT(*) AS n FROM contacts WHERE first_name = 'Nope'`), 0, 'nothing was written')
})

test('assignee=mine, unassigned and <userId> filter contacts, deals and tasks', async () => {
  const h = await createHarness()
  const me = await h.me()
  addMember(h, me.workspace.id)

  const mine = await h.request('/contacts', { method: 'POST', json: { firstName: 'MinePerson', assigneeId: 'local-user' } })
  const theirs = await h.request('/contacts', { method: 'POST', json: { firstName: 'TheirsPerson', assigneeId: 'teammate' } })
  const loose = await h.request('/contacts', { method: 'POST', json: { firstName: 'LoosePerson' } })
  assert.equal([mine, theirs, loose].filter((r) => r.status === 201).length, 3)

  const mineList = await h.request('/contacts?assignee=mine&q=Person')
  assert.deepEqual(mineList.body.items.map((c) => c.firstName), ['MinePerson'])
  const unassigned = await h.request('/contacts?assignee=unassigned&q=Person')
  assert.deepEqual(unassigned.body.items.map((c) => c.firstName), ['LoosePerson'])
  const teammate = await h.request('/contacts?assignee=teammate&q=Person')
  assert.deepEqual(teammate.body.items.map((c) => c.firstName), ['TheirsPerson'])

  const deal = await h.request('/deals', { method: 'POST', json: { title: 'Filtered deal', assigneeId: 'teammate' } })
  assert.equal(deal.status, 201)
  const board = await h.request('/deals?assignee=teammate')
  assert.ok(board.body.items.some((d) => d.id === deal.body.deal.id))
  const boardMine = await h.request('/deals?assignee=mine')
  assert.ok(!boardMine.body.items.some((d) => d.id === deal.body.deal.id))

  const task = await h.request('/tasks', { method: 'POST', json: { title: 'Filtered task', assigneeId: 'teammate' } })
  assert.equal(task.status, 201)
  const tasks = await h.request('/tasks?assignee=teammate&status=all')
  assert.ok(tasks.body.items.some((t) => t.id === task.body.task.id))
})

test('bulk assign updates contacts and deals, and unassigns with null', async () => {
  const h = await createHarness()
  const me = await h.me()
  addMember(h, me.workspace.id)

  const a = await h.request('/contacts', { method: 'POST', json: { firstName: 'BulkA' } })
  const b = await h.request('/contacts', { method: 'POST', json: { firstName: 'BulkB' } })
  const ids = [a.body.contact.id, b.body.contact.id]
  const assigned = await h.request('/contacts/assign', { method: 'POST', json: { ids, assigneeId: 'teammate' } })
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body))
  assert.equal(assigned.body.updated, 2)
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM contacts WHERE assignee_id = 'teammate' AND id IN (?, ?)`, ...ids), 2)
  assert.equal(one(h, `SELECT updated_by FROM contacts WHERE id = ?`, ids[0]).updated_by, 'local-user')

  const cleared = await h.request('/contacts/assign', { method: 'POST', json: { ids, assigneeId: null } })
  assert.equal(cleared.status, 200)
  assert.equal(count(h, `SELECT COUNT(*) AS n FROM contacts WHERE assignee_id IS NULL AND id IN (?, ?)`, ...ids), 2)

  const deal = await h.request('/deals', { method: 'POST', json: { title: 'Bulk deal' } })
  const deals = await h.request('/deals/assign', { method: 'POST', json: { ids: [deal.body.deal.id], assigneeId: 'teammate' } })
  assert.equal(deals.status, 200)
  assert.equal(deals.body.updated, 1)

  const tooMany = await h.request('/contacts/assign', {
    method: 'POST',
    json: { ids: Array.from({ length: 201 }, (_, i) => `id-${i}`), assigneeId: null },
  })
  assert.equal(tooMany.status, 400)
})

test('a link to another workspace is refused with cross_workspace_link', async () => {
  const h = await createHarness()
  const me = await h.me()
  h.db.sqlite
    .prepare(`INSERT INTO workspace_records (id, name, demo_mode, record_visibility, created_at, legacy_owner_sub) VALUES ('ws-other', 'Other', 0, 'all', 1, 'other-owner')`)
    .run()
  h.db.sqlite
    .prepare(
      `INSERT INTO companies (id, owner_sub, workspace_id, name, hue, created_at, updated_at) VALUES ('co-other', 'other-owner', 'ws-other', 'Foreign Co', 1, 1, 1)`,
    )
    .run()

  const contact = await h.request('/contacts', { method: 'POST', json: { firstName: 'Linker', companyId: 'co-other' } })
  assert.equal(contact.status, 400)
  assert.equal(contact.body.error, 'cross_workspace_link')

  const deal = await h.request('/deals', { method: 'POST', json: { title: 'Foreign link', companyId: 'co-other' } })
  assert.equal(deal.body.error, 'cross_workspace_link')

  const local = await h.request('/contacts', { method: 'POST', json: { firstName: 'LocalOwner' } })
  const patched = await h.request(`/contacts/${local.body.contact.id}`, { method: 'PATCH', json: { companyId: 'co-other' } })
  assert.equal(patched.status, 400)
  assert.equal(patched.body.error, 'cross_workspace_link')
  assert.ok(me.workspace.id)
})

test('a member may edit only what they created or are assigned', async () => {
  const h = await createHarness()
  const me = await h.me()
  h.setRole('member')

  const own = await h.request('/contacts', { method: 'POST', json: { firstName: 'MyContact' } })
  assert.equal((await h.request(`/contacts/${own.body.contact.id}`, { method: 'PATCH', json: { title: 'Owner' } })).status, 200)

  h.db.sqlite
    .prepare(
      `INSERT INTO contacts (id, owner_sub, workspace_id, first_name, last_name, status, hue, last_activity_at, created_by, updated_by, created_at, updated_at)
       VALUES ('stranger-contact', 'local-user', ?, 'Stranger', '', 'lead', 3, 1, 'someone-else', 'someone-else', 1, 1)`,
    )
    .run(me.workspace.id)

  const denied = await h.request('/contacts/stranger-contact', { method: 'PATCH', json: { title: 'Hijacked' } })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'forbidden')
  assert.equal(one(h, `SELECT title FROM contacts WHERE id = 'stranger-contact'`).title, null, 'nothing was written')

  const bulk = await h.request('/contacts/assign', { method: 'POST', json: { ids: ['stranger-contact'], assigneeId: null } })
  assert.equal(bulk.status, 403)

  h.db.sqlite.prepare(`UPDATE contacts SET assignee_id = 'local-user' WHERE id = 'stranger-contact'`).run()
  assert.equal((await h.request(`/contacts/stranger-contact`, { method: 'PATCH', json: { title: 'Assignee' } })).status, 200)
})

test('members endpoint powers the pickers and hides emails from plain members', async () => {
  const h = await createHarness()
  const me = await h.me()
  addMember(h, me.workspace.id, 'teammate')
  addMember(h, me.workspace.id, 'gone')
  h.db.sqlite.prepare(`UPDATE users SET status = 'deactivated' WHERE id = 'gone'`).run()

  const asOwner = await h.request('/members')
  assert.equal(asOwner.status, 200)
  const ids = asOwner.body.items.map((m) => m.id)
  assert.deepEqual(ids.sort(), ['local-user', 'teammate'], 'active members only')
  assert.equal(asOwner.body.items.find((m) => m.id === 'local-user').isYou, true)
  assert.ok(asOwner.body.items.every((m) => typeof m.email === 'string'), 'owner sees emails')

  h.setRole('member')
  const asMember = await h.request('/members')
  assert.equal(asMember.status, 200)
  assert.equal(asMember.body.items.length, 2, 'members still see names for attribution')
  assert.ok(asMember.body.items.every((m) => m.email === undefined), 'members do not see emails')

  h.setRole('viewer')
  assert.equal((await h.request('/members')).status, 200, 'viewers need names to read timelines')
})
