// Duplicate detection and merge: clusters by email and name, children moved to
// the primary, the primary wins on conflicts, secondaries are deleted, and a
// merge never reaches across workspaces.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('duplicates and merge', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  const primary = (
    await h.request('/contacts', {
      method: 'POST',
      json: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.test', phone: '', title: 'Analyst' },
    })
  ).body.contact
  const secondary = (
    await h.request('/contacts', {
      method: 'POST',
      json: { firstName: 'Ada', lastName: 'Lovelace', email: 'ADA@example.test', phone: '+1 (555) 010-9999' },
    })
  ).body.contact

  const note = await h.request('/activities', { method: 'POST', json: { kind: 'note', body: 'Met at the fair', contactId: secondary.id } })
  assert.equal(note.status, 201)
  const otherDeal = await h.request('/deals', { method: 'POST', json: { title: 'Difference engine', value: 5000, contactId: secondary.id } })
  assert.equal(otherDeal.status, 201)
  const task = await h.request('/tasks', { method: 'POST', json: { title: 'Send deck', contactId: secondary.id } })
  assert.equal(task.status, 201)

  test('clusters group exact emails and similar names', async () => {
    const response = await h.request('/duplicates?entity=contacts')
    assert.equal(response.status, 200)
    assert.equal(response.body.entity, 'contacts')
    assert.ok(response.body.scanned >= 2)

    const byEmail = response.body.clusters.find((cluster) => cluster.reason === 'email')
    assert.ok(byEmail, 'the shared email produced a cluster')
    assert.deepEqual(
      byEmail.records.map((record) => record.id).sort(),
      [primary.id, secondary.id].sort(),
    )

    const byName = response.body.clusters.find((cluster) => cluster.reason === 'name')
    assert.ok(byName, 'the identical names produced a cluster')
  })

  test('a different name is not a duplicate', async () => {
    await h.request('/contacts', { method: 'POST', json: { firstName: 'Charles', lastName: 'Babbage' } })
    const response = await h.request('/duplicates?entity=contacts')
    const named = response.body.clusters.filter((cluster) => cluster.reason === 'name')
    assert.ok(named.every((cluster) => !cluster.records.some((record) => record.name === 'Charles Babbage')))
  })

  test('merging moves children, fills blanks, keeps the primary values and deletes the secondary', async () => {
    const response = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: primary.id, mergeIds: [secondary.id] } })
    assert.equal(response.status, 200)
    assert.equal(response.body.merged, 2)
    assert.equal(response.body.record.id, primary.id)
    assert.equal(response.body.record.email, 'ada@example.test', 'the primary email wins')
    assert.equal(response.body.record.phone, '+1 (555) 010-9999', 'the empty phone was filled')
    assert.equal(response.body.record.title, 'Analyst')

    const detail = await h.request(`/contacts/${primary.id}`)
    assert.equal(detail.status, 200)
    assert.ok(detail.body.deals.some((deal) => deal.id === otherDeal.body.deal.id), 'the deal moved')
    assert.ok(detail.body.activities.some((activity) => activity.body === 'Met at the fair'), 'the note moved')

    const tasks = await h.sql('SELECT contact_id FROM tasks WHERE workspace_id = (SELECT workspace_id FROM contacts WHERE id = ?) AND title = ?', primary.id, 'Send deck')
    assert.equal(tasks[0].contact_id, primary.id, 'the task moved')

    const gone = await h.request(`/contacts/${secondary.id}`)
    assert.equal(gone.status, 404, 'the secondary is deleted')

    const remaining = await h.sql('SELECT id FROM contacts WHERE email = ?', 'ADA@example.test')
    assert.equal(remaining.length, 0)
  })

  test('the cluster disappears once merged', async () => {
    const response = await h.request('/duplicates?entity=contacts')
    assert.ok(!response.body.clusters.some((cluster) => cluster.records.some((record) => record.id === secondary.id)))
  })

  test('a company merge moves its contacts and deals', async () => {
    const kept = (await h.request('/companies', { method: 'POST', json: { name: 'Northwind', domain: 'northwind.test' } })).body.company
    const dupe = (await h.request('/companies', { method: 'POST', json: { name: 'Northwind', domain: 'www.northwind.test', industry: 'Rail' } })).body.company
    const contact = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Grace', companyId: dupe.id } })).body.contact

    const clusters = await h.request('/duplicates?entity=companies')
    assert.ok(clusters.body.clusters.some((cluster) => cluster.reason === 'domain'))

    const merged = await h.request('/merge', { method: 'POST', json: { entity: 'companies', primaryId: kept.id, mergeIds: [dupe.id] } })
    assert.equal(merged.status, 200)
    assert.equal(merged.body.record.industry, 'Rail', 'the blank industry was filled')

    const detail = await h.request(`/companies/${kept.id}`)
    assert.ok(detail.body.contacts.some((item) => item.id === contact.id))
    assert.equal((await h.request(`/companies/${dupe.id}`)).status, 404)
  })

  test('invalid merges are refused', async () => {
    const selfOnly = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: primary.id, mergeIds: [primary.id] } })
    assert.equal(selfOnly.status, 400)

    const missing = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: primary.id, mergeIds: ['ct_nope'] } })
    assert.equal(missing.status, 404)
  })

  test('a cross-workspace merge is refused', async () => {
    h.actAs(other)
    const own = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Own' } })).body.contact
    const mixed = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: own.id, mergeIds: [primary.id] } })
    assert.equal(mixed.status, 404)

    const foreignPrimary = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: primary.id, mergeIds: [own.id] } })
    assert.equal(foreignPrimary.status, 404)

    const clusters = await h.request('/duplicates?entity=contacts')
    assert.ok(clusters.body.clusters.every((cluster) => cluster.records.every((record) => record.id !== primary.id)))
    assert.equal((await h.request(`/contacts/${own.id}`)).status, 200, 'the refused merge changed nothing')

    h.actAs(owner)
    assert.equal((await h.request(`/contacts/${primary.id}`)).status, 200, 'the other workspace’s record is untouched')
  })

  test('a member may not merge records they did not create', async () => {
    const mine = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Member', lastName: 'Made' } })).body.contact
    // Someone else in the workspace owns the primary record.
    h.db.sqlite.prepare('UPDATE contacts SET created_by = ? WHERE id = ?').run('user-someone-else', primary.id)
    h.setRole('member')
    const attempt = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: primary.id, mergeIds: [mine.id] } })
    assert.equal(attempt.status, 403)
    h.setRole('owner')

    // The owner may merge it, and an empty merge list is still refused.
    const empty = await h.request('/merge', { method: 'POST', json: { entity: 'contacts', primaryId: mine.id, mergeIds: [] } })
    assert.equal(empty.status, 400)
  })
})
