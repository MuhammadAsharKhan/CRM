// Saved segments and tour state: the two tenant tables that back the list
// filters and the first-run tour. Both are per-workspace, both are per-person
// where it matters, and neither may leak across a workspace boundary.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('saved segments', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const colleague = userFixture({ uid: 'segment-mate', email: 'mate@example.test', name: 'Segment Mate' })
  const other = userFixture()

  // Two contacts so a status filter has something to remove.
  const lead = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Lead', status: 'lead' } })).body.contact
  const customer = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Customer', status: 'customer' } })).body.contact
  const workspaceId = (await h.me()).workspace.id

  /** A second active member of the owner's workspace. */
  function addColleague() {
    const t = Date.now()
    h.db.sqlite
      .prepare(`INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)`)
      .run(colleague.uid, colleague.email, colleague.name, t, t)
    h.db.sqlite
      .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)`)
      .run(workspaceId, colleague.uid, t, t)
  }

  let segmentId

  test('a private segment is stored, listed and applied to the list query', async () => {
    const created = await h.request('/segments', {
      method: 'POST',
      json: { entity: 'contacts', name: 'Open leads', filters: { status: 'lead', sort: 'name' }, isShared: false },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    segmentId = created.body.segment.id
    assert.equal(created.body.segment.entity, 'contacts')
    assert.deepEqual(created.body.segment.filters, { status: 'lead', sort: 'name' })
    assert.equal(created.body.segment.isShared, false)
    assert.equal(created.body.segment.mine, true)

    const listed = await h.request('/segments?entity=contacts')
    assert.ok(listed.body.items.some((item) => item.id === segmentId))

    const all = await h.request('/contacts?pageSize=100')
    const filtered = await h.request(`/contacts?segment=${segmentId}&pageSize=100`)
    assert.equal(filtered.status, 200)
    assert.ok(filtered.body.total < all.body.total, 'the saved filter narrowed the list')
    assert.ok(filtered.body.items.every((item) => item.status === 'lead'))
    assert.ok(filtered.body.items.some((item) => item.id === lead.id))
    assert.ok(!filtered.body.items.some((item) => item.id === customer.id))

    // Explicit params win over the saved ones.
    const overridden = await h.request(`/contacts?segment=${segmentId}&status=customer&pageSize=100`)
    assert.ok(overridden.body.items.some((item) => item.id === customer.id))
  })

  test('a shared segment is visible to a teammate, a private one is not', async () => {
    addColleague()
    const shared = await h.request('/segments', {
      method: 'POST',
      json: { entity: 'contacts', name: 'Everyone: customers', filters: { status: 'customer' }, isShared: true },
    })
    assert.equal(shared.status, 201, JSON.stringify(shared.body))
    assert.equal(shared.body.segment.mine, false, 'a shared segment belongs to the workspace, not the person')

    h.actAs(colleague)
    const theirs = await h.request('/segments?entity=contacts')
    assert.ok(theirs.body.items.some((item) => item.id === shared.body.segment.id), 'the shared segment is listed')
    assert.ok(!theirs.body.items.some((item) => item.id === segmentId), 'the owner’s private segment is not')

    // Using somebody else's private segment id is ignored, not honoured.
    const ignored = await h.request(`/contacts?segment=${segmentId}&pageSize=100`)
    const plain = await h.request('/contacts?pageSize=100')
    assert.equal(ignored.body.total, plain.body.total, 'the filters were not applied')

    // A member may not publish to the workspace.
    const denied = await h.request('/segments', { method: 'POST', json: { entity: 'contacts', name: 'Team view', filters: {}, isShared: true } })
    assert.equal(denied.status, 403)

    // Nor rename or delete one they do not own.
    assert.equal((await h.request(`/segments/${segmentId}`, { method: 'PATCH', json: { name: 'Hijack' } })).status, 404)
    assert.equal((await h.request(`/segments/${segmentId}`, { method: 'DELETE' })).status, 404)
    h.actAs(owner)
  })

  test('a shared segment can be renamed by an admin and deleted by its creator', async () => {
    const created = await h.request('/segments', { method: 'POST', json: { entity: 'deals', name: 'Rotting deals', filters: { rotting: '1' }, isShared: true } })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    const renamed = await h.request(`/segments/${created.body.segment.id}`, { method: 'PATCH', json: { name: 'Needs attention' } })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.body.segment.name, 'Needs attention')
    assert.equal((await h.request(`/segments/${created.body.segment.id}`, { method: 'DELETE' })).status, 200)
    assert.ok(!(await h.request('/segments')).body.items.some((item) => item.id === created.body.segment.id))
  })

  test('bad input is refused and a foreign workspace sees nothing', async () => {
    assert.equal((await h.request('/segments', { method: 'POST', json: { entity: 'invoices', name: 'Nope' } })).status, 400)
    assert.equal((await h.request('/segments', { method: 'POST', json: { entity: 'contacts', name: '' } })).status, 400)
    assert.equal(
      (await h.request('/segments', { method: 'POST', json: { entity: 'contacts', name: 'SQL attempt', filters: { '1=1': 'x' } } })).status,
      400,
      'an unknown filter key is refused rather than stored',
    )

    h.actAs(other)
    await h.me()
    assert.deepEqual((await h.request('/segments')).body.items, [])
    assert.equal((await h.request(`/segments/${segmentId}`, { method: 'PATCH', json: { name: 'Foreign' } })).status, 404)
    assert.equal((await h.request(`/segments/${segmentId}`, { method: 'DELETE' })).status, 404)
    h.actAs(owner)
    assert.equal((await h.request(`/segments/${segmentId}`, { method: 'PATCH', json: { name: 'Still mine' } })).status, 200)
  })
})

describe('tour state', async () => {
  const h = await createHarness()

  test('the tour starts visible, is dismissed once, and stays dismissed', async () => {
    const before = await h.request('/tours/onboarding')
    assert.equal(before.status, 200)
    assert.equal(before.body.dismissed, false)
    assert.equal(before.body.dismissedAt, null)

    const dismissed = await h.request('/tours/onboarding/dismiss', { method: 'POST' })
    assert.equal(dismissed.status, 200)
    assert.equal(dismissed.body.dismissed, true)
    assert.ok(dismissed.body.dismissedAt > 0)

    const after = await h.request('/tours/onboarding')
    assert.equal(after.body.dismissed, true)

    // Dismissing twice keeps the first timestamp: the flag is written once.
    const again = await h.request('/tours/onboarding/dismiss', { method: 'POST' })
    assert.equal(again.body.dismissedAt, dismissed.body.dismissedAt)
    assert.equal(h.one(`SELECT COUNT(*) AS n FROM user_tours WHERE tour = 'onboarding'`).n, 1)
  })

  test('tour state is per person and per workspace', async () => {
    const other = userFixture()
    h.actAs(other)
    await h.me()
    assert.equal((await h.request('/tours/onboarding')).body.dismissed, false, 'a new account sees its own tour')

    const workspaceId = (await h.me()).workspace.id
    h.db.sqlite
      .prepare(`INSERT INTO user_tours (workspace_id, user_id, tour, dismissed_at) VALUES (?, ?, 'onboarding', ?)`)
      .run(workspaceId, 'local-user', Date.now())
    // The other person's dismissal in this workspace does not hide the tour for them…
    assert.equal((await h.request('/tours/onboarding')).body.dismissed, false)
    // …and an unknown tour is a 404 everywhere.
    assert.equal((await h.request('/tours/pricing')).status, 404)
    assert.equal((await h.request('/tours/pricing/dismiss', { method: 'POST' })).status, 404)
  })
})
