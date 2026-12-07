// Audit log: every create, update and delete leaves one row, with the actor and
// the target, readable only by owners and admins.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('audit log', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  const deal = (await h.request('/deals', { method: 'POST', json: { title: 'Audited deal', value: 1200 } })).body.deal
  await h.request(`/deals/${deal.id}`, { method: 'PATCH', json: { title: 'Audited deal v2' } })

  test('create, update and delete each write a row', async () => {
    const page = (await h.request('/audit?pageSize=100')).body
    assert.ok(page.total >= 2)

    const created = page.items.find((event) => event.action === 'deal.create' && event.targetId === deal.id)
    assert.ok(created, 'the create is logged with the new id')
    assert.equal(created.targetType, 'deal')
    assert.equal(created.actorId, owner.uid)
    assert.ok(created.actorName, 'the actor name is joined in')

    const updated = page.items.find((event) => event.action === 'deal.update' && event.targetId === deal.id)
    assert.ok(updated, 'the patch is logged')

    await h.request(`/deals/${deal.id}`, { method: 'DELETE' })
    const afterDelete = (await h.request('/audit?pageSize=100')).body.items
    assert.ok(afterDelete.some((event) => event.action === 'deal.delete' && event.targetId === deal.id))
  })

  test('a role change is logged as a member event', async () => {
    const members = (await h.request('/members')).body.items
    const target = members.find((member) => member.id !== owner.uid)
    if (!target) return
    const changed = await h.request(`/members/${target.id}`, { method: 'PATCH', json: { role: 'admin' } })
    assert.equal(changed.status, 200)
    const events = (await h.request('/audit?action=member')).body.items
    assert.ok(events.some((event) => event.action === 'member.update' && event.targetId === target.id))
  })

  test('filters narrow by action and actor', async () => {
    const byAction = (await h.request('/audit?action=deal')).body.items
    assert.ok(byAction.length > 0)
    assert.ok(byAction.every((event) => event.action.startsWith('deal.')))

    const mine = (await h.request(`/audit?actorId=${owner.uid}`)).body.items
    assert.ok(mine.length > 0)
    assert.ok(mine.every((event) => event.actorId === owner.uid))

    const none = (await h.request('/audit?actorId=user-nobody')).body.items
    assert.deepEqual(none, [])
  })

  test('a failing bookkeeping write never fails the save', async () => {
    // Make the audit insert fail at the database: the deal must still be created.
    h.db.sqlite.exec(`CREATE TRIGGER audit_offline BEFORE INSERT ON audit_events BEGIN SELECT RAISE(ABORT, 'audit offline'); END`)
    try {
      const saved = await h.request('/deals', { method: 'POST', json: { title: 'Saved without an audit row' } })
      assert.equal(saved.status, 201, 'the save survives a broken audit write')
    } finally {
      h.db.sqlite.exec('DROP TRIGGER audit_offline')
    }

    // The same for the webhook queue, which the same middleware writes.
    h.db.sqlite.exec(`CREATE TRIGGER webhooks_offline BEFORE INSERT ON webhook_deliveries BEGIN SELECT RAISE(ABORT, 'queue offline'); END`)
    try {
      const saved = await h.request('/deals', { method: 'POST', json: { title: 'Saved without a webhook row' } })
      assert.equal(saved.status, 201, 'the save survives a broken webhook write')
    } finally {
      h.db.sqlite.exec('DROP TRIGGER webhooks_offline')
    }

    // And the log works again once the table is back.
    const after = await h.request('/deals', { method: 'POST', json: { title: 'Logged after the outage' } })
    const events = (await h.request('/audit?pageSize=100')).body.items
    assert.ok(events.some((event) => event.action === 'deal.create' && event.targetId === after.body.deal.id))
  })

  test('members and viewers cannot read the log', async () => {
    h.setRole('member')
    assert.equal((await h.request('/audit')).status, 403)
    h.setRole('viewer')
    assert.equal((await h.request('/audit')).status, 403)
    h.setRole('owner')

    h.actAs(other)
    const foreign = (await h.request('/audit')).body
    assert.deepEqual(foreign.items, [], 'another workspace sees nothing')
    h.actAs(owner)
  })
})
