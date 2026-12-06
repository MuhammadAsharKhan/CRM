// Adversarial tenant isolation: every entity is created in workspace A, then
// workspace B tries to read, change and delete it by id.
//
// The contract is 404 for a foreign id (never 403): a 403 would confirm the
// record exists, which is an enumeration oracle. This suite asserts the status,
// the error code, that B's list endpoints never show the row, and that A's data
// is still in the database afterwards.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness, pngBytes } from './support/worker.mjs'

const A = { uid: 'isolation-owner-a', email: 'owner-a@isolation.test', name: 'Owner A' }
const B = { uid: 'isolation-owner-b', email: 'owner-b@isolation.test', name: 'Owner B' }

/** Unique text so a leaked row is unmistakable in any response body. */
const marker = `Iso${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

async function createWorkspaceA(h) {
  h.actAs(A)
  const me = await h.me()
  assert.equal(me.workspace.role, 'owner')

  const company = await h.request('/companies', { method: 'POST', json: { name: `${marker} Robotics` } })
  assert.equal(company.status, 201, JSON.stringify(company.body))
  const companyId = company.body.company.id

  const contact = await h.request('/contacts', {
    method: 'POST',
    json: { firstName: `${marker}Person`, lastName: 'Secret', email: `${marker.toLowerCase()}@a.test`, companyId },
  })
  assert.equal(contact.status, 201, JSON.stringify(contact.body))
  const contactId = contact.body.contact.id

  const deal = await h.request('/deals', {
    method: 'POST',
    json: { title: `${marker} Deal`, value: 42000, companyId, contactId },
  })
  assert.equal(deal.status, 201, JSON.stringify(deal.body))
  const dealId = deal.body.deal.id

  const activity = await h.request('/activities', {
    method: 'POST',
    json: { kind: 'note', body: `${marker} note`, dealId, contactId },
  })
  assert.equal(activity.status, 201, JSON.stringify(activity.body))

  const task = await h.request('/tasks', { method: 'POST', json: { title: `${marker} Task`, contactId, dealId } })
  assert.equal(task.status, 201, JSON.stringify(task.body))

  const file = await h.upload('/files', {
    bytes: pngBytes(),
    name: `${marker}.png`,
    type: 'image/png',
    fields: { contactId },
  })
  assert.equal(file.status, 201, JSON.stringify(file.body))

  const field = await h.request('/custom-fields', {
    method: 'POST',
    json: { entityType: 'contact', label: `${marker} Field`, type: 'text' },
  })
  assert.equal(field.status, 201, JSON.stringify(field.body))

  const pipeline = await h.request('/pipelines', {
    method: 'POST',
    json: { name: `${marker} Pipeline`, stages: [{ label: 'One', probability: 25 }, { label: 'Two', probability: 75 }] },
  })
  assert.equal(pipeline.status, 201, JSON.stringify(pipeline.body))

  const sequence = await h.request('/sequences', {
    method: 'POST',
    json: { name: `${marker} Cadence`, steps: [{ delayDays: 0, createTask: true }] },
  })
  assert.equal(sequence.status, 201, JSON.stringify(sequence.body))

  const goal = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: 12345 } })
  assert.equal(goal.status, 201, JSON.stringify(goal.body))

  const webhook = await h.request('/webhooks', {
    method: 'POST',
    json: { url: `https://hooks.${marker.toLowerCase()}.test/crm`, events: ['deal.created'] },
  })
  assert.equal(webhook.status, 201, JSON.stringify(webhook.body))

  const share = await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: dealId, ttlDays: 7 } })
  assert.equal(share.status, 201, JSON.stringify(share.body))

  return {
    workspaceId: me.workspace.id,
    me,
    ownerId: A.uid,
    companyId,
    contactId,
    dealId,
    activityId: activity.body.activity.id,
    taskId: task.body.task.id,
    fileId: file.body.file.id,
    fieldId: field.body.field.id,
    pipelineId: pipeline.body.pipeline.id,
    sequenceId: sequence.body.sequence.id,
    goalId: goal.body.goal.id,
    webhookId: webhook.body.webhook.id,
    shareId: share.body.link.id,
  }
}

test('a workspace B cannot read, change or delete any of A’s records by id', async () => {
  const h = await createHarness()
  const a = await createWorkspaceA(h)

  h.actAs(B)
  const b = await h.me()
  assert.notEqual(b.workspace.id, a.workspaceId, 'each account resolves its own workspace')

  /** One entity: an optional detail route, an optional PATCH, an optional DELETE. */
  const entities = [
    { name: 'contact', path: 'contacts', id: a.contactId, get: true, patch: { firstName: 'Hijacked' }, del: true, table: 'contacts' },
    { name: 'company', path: 'companies', id: a.companyId, get: true, patch: { name: 'Hijacked' }, del: true, table: 'companies' },
    { name: 'deal', path: 'deals', id: a.dealId, get: true, patch: { title: 'Hijacked' }, del: true, table: 'deals' },
    { name: 'task', path: 'tasks', id: a.taskId, patch: { title: 'Hijacked' }, del: true, table: 'tasks' },
    { name: 'activity', path: 'activities', id: a.activityId, del: true, table: 'activities' },
    { name: 'file', path: 'files', id: a.fileId, get: true, del: true, table: 'files' },
    { name: 'custom field', path: 'custom-fields', id: a.fieldId, patch: { label: 'Hijacked' }, del: true, table: 'custom_fields' },
    { name: 'pipeline', path: 'pipelines', id: a.pipelineId, patch: { name: 'Hijacked' }, del: true, table: 'pipelines' },
    { name: 'sequence', path: 'sequences', id: a.sequenceId, patch: { name: 'Hijacked' }, del: true, table: 'sequences' },
    { name: 'goal', path: 'goals', id: a.goalId, patch: { target: 999 }, del: true, table: 'goals' },
    { name: 'webhook', path: 'webhooks', id: a.webhookId, patch: { events: ['deal.updated'] }, del: true, table: 'webhooks' },
    { name: 'share link', path: 'share-links', id: a.shareId, del: true, table: 'share_links' },
  ]

  for (const entity of entities) {
    const base = `/${entity.path}/${entity.id}`

    if (entity.get) {
      const detail = await h.request(base)
      assert.equal(detail.status, 404, `${entity.name}: GET must be 404, got ${detail.status}`)
      assert.equal(detail.body.error, 'not_found')
    }

    if (entity.patch) {
      const patched = await h.request(base, { method: 'PATCH', json: entity.patch })
      assert.equal(patched.status, 404, `${entity.name}: PATCH must be 404, got ${patched.status} ${JSON.stringify(patched.body)}`)
      assert.equal(patched.body.error, 'not_found')
    }

    if (entity.del) {
      // A record outside the workspace is a 404. A few delete routes are also
      // idempotent for a row that is already gone (they answer 200 and touch
      // nothing); that is allowed here because it reveals nothing — the row is
      // checked below to still exist and still belong to A.
      const deleted = await h.request(base, { method: 'DELETE' })
      assert.ok(deleted.status === 404 || deleted.status === 200, `${entity.name}: DELETE returned ${deleted.status}`)
      if (deleted.status === 404) assert.equal(deleted.body.error, 'not_found')
    }

    // The row is still A's, unchanged, after every attempt above.
    const row = h.one(`SELECT workspace_id FROM ${entity.table} WHERE id = ?`, entity.id)
    assert.ok(row, `${entity.name}: the row still exists`)
    assert.equal(row.workspace_id, a.workspaceId, `${entity.name}: still owned by workspace A`)
  }

  // A's own detail routes still work: the 404s above were about B, not the ids.
  h.actAs(A)
  assert.equal((await h.request(`/contacts/${a.contactId}`)).status, 200)
  assert.equal((await h.request(`/deals/${a.dealId}`)).status, 200)
})

test('list endpoints ignore a foreign id and never return B a row from A', async () => {
  const h = await createHarness()
  const a = await createWorkspaceA(h)

  h.actAs(B)
  await h.me()

  const filters = [
    `/activities?contactId=${a.contactId}`,
    `/activities?dealId=${a.dealId}`,
    `/activities?companyId=${a.companyId}`,
    `/tasks?contactId=${a.contactId}`,
    `/tasks?dealId=${a.dealId}`,
  ]
  for (const path of filters) {
    const response = await h.request(path)
    assert.equal(response.status, 200, path)
    assert.equal(response.body.items.length, 0, `${path} returned ${response.body.items.length} row(s)`)
  }

  // Search and the list searches match on text, so a unique marker proves it.
  for (const path of [`/contacts?q=${marker}`, `/companies?q=${marker}`, `/search?q=${marker}`, `/search?q=${marker}&type=contacts`, `/search?q=${marker}&type=deals`]) {
    const response = await h.request(path)
    assert.equal(response.status, 200, path)
    assert.ok(!JSON.stringify(response.body).includes(marker), `${path} leaked workspace A data`)
    if (Array.isArray(response.body.items)) assert.equal(response.body.items.length, 0, `${path} returned rows`)
  }

  // A record count proves the search path above actually has data to hide.
  h.actAs(A)
  const own = await h.request(`/contacts?q=${marker}`)
  assert.equal(own.body.items.length, 1)
})

test('links and uploads cannot be pointed at another workspace’s rows', async () => {
  const h = await createHarness()
  const a = await createWorkspaceA(h)

  h.actAs(B)
  await h.me()

  const linkedContact = await h.request('/contacts', { method: 'POST', json: { firstName: 'Linker', companyId: a.companyId } })
  assert.equal(linkedContact.status, 400, 'a foreign companyId is refused')
  assert.equal(linkedContact.body.error, 'cross_workspace_link')

  const linkedDeal = await h.request('/deals', { method: 'POST', json: { title: 'Linked', contactId: a.contactId } })
  assert.equal(linkedDeal.status, 400)

  const upload = await h.upload('/files', {
    bytes: pngBytes(),
    name: 'linked.png',
    type: 'image/png',
    fields: { contactId: a.contactId },
  })
  assert.equal(upload.status, 400)
  assert.equal(upload.body.error, 'cross_workspace_link')

  const enrollment = await h.request(`/sequences/${a.sequenceId}/enroll`, {
    method: 'POST',
    json: { contactIds: [] },
  })
  assert.equal(enrollment.status, 404, 'someone else’s cadence is not enrollable')

  const hookTest = await h.request(`/webhooks/${a.webhookId}/test`, { method: 'POST' })
  assert.equal(hookTest.status, 404)
})

test('notifications and the audit log are per workspace and per person', async () => {
  const h = await createHarness()
  const a = await createWorkspaceA(h)
  h.actAs(B)
  const b = await h.me()

  // Notifications are written by the system (assignments, cadence steps), so
  // seed one row for each workspace and check what each account can reach.
  const insert = h.db.sqlite.prepare(
    `INSERT INTO notifications (id, workspace_id, user_id, type, title, body, link, read_at, created_at)
     VALUES (?, ?, ?, 'mention', ?, NULL, NULL, NULL, ?)`,
  )
  insert.run(`ntf-a-${marker}`, a.workspaceId, A.uid, `${marker} for A`, Date.now())
  insert.run(`ntf-b-${marker}`, b.workspace.id, B.uid, `${marker} for B`, Date.now())

  const bList = await h.request('/notifications')
  assert.equal(bList.status, 200)
  assert.deepEqual(
    bList.body.items.map((item) => item.id),
    [`ntf-b-${marker}`],
    'B sees only their own notification',
  )

  const foreignRead = await h.request(`/notifications/ntf-a-${marker}/read`, { method: 'POST' })
  assert.equal(foreignRead.status, 404, 'A’s notification cannot be marked read by B')
  assert.equal(h.one(`SELECT read_at FROM notifications WHERE id = ?`, `ntf-a-${marker}`).read_at, null)

  // A's audit log holds A's mutations; B's holds B's, never both.
  h.actAs(A)
  const aAudit = await h.request('/audit')
  assert.equal(aAudit.status, 200)
  assert.ok(aAudit.body.items.length > 0, 'A has audit rows')
  assert.ok(aAudit.body.items.some((event) => event.targetId === a.contactId), 'A’s own audit mentions A’s contact')

  h.actAs(B)
  const bAudit = await h.request('/audit')
  assert.equal(bAudit.status, 200)
  assert.ok(!JSON.stringify(bAudit.body).includes(a.contactId), 'B’s audit never includes A’s contact')
  assert.ok(!JSON.stringify(bAudit.body).includes(a.dealId), 'B’s audit never includes A’s deal')

  // Audit rows written for A are invisible in B's log even by target id.
  h.db.sqlite
    .prepare(
      `INSERT INTO audit_events (id, workspace_id, actor_id, action, target_type, target_id, metadata, created_at)
       VALUES (?, ?, ?, 'contact.updated', 'contact', ?, '{}', ?)`,
    )
    .run(`aud-${marker}`, a.workspaceId, A.uid, a.contactId, Date.now())
  const afterInsert = await h.request('/audit')
  assert.ok(!JSON.stringify(afterInsert.body).includes(a.contactId), 'a foreign audit row (and its target id) is never listed')
})

test('the public demo workspace is a separate tenant with no write access', async () => {
  const h = await createHarness()
  h.actAs(A)
  const a = await h.me()

  const demo = await h.request('/demo/me', { token: null })
  assert.equal(demo.status, 200)
  assert.notEqual(demo.body.workspace.id, a.workspaceId, 'the demo is not the caller’s workspace')
  assert.equal(demo.body.workspace.demoMode, true)

  const write = await h.request('/demo/contacts', { method: 'POST', json: { firstName: 'DemoWrite' } })
  assert.equal(write.status, 403)
  assert.equal(write.body.error, 'read_only_demo')
})
