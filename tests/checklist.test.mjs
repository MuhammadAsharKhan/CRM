// The getting-started card is derived from real data and hidden for good once
// dismissed: those are the two things this file pins down.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('getting-started checklist', async () => {
  const h = await createHarness()
  const owner = h.caller()

  test('a fresh workspace starts with every step open', async () => {
    await h.request('/workspace/data', { method: 'DELETE' })

    const checklist = (await h.request('/checklist')).body
    assert.equal(checklist.dismissed, false)
    assert.equal(checklist.completed, false)
    assert.equal(checklist.items.length, 6)
    assert.deepEqual(
      checklist.items.map((item) => item.key),
      ['company', 'contact', 'deal', 'teammate', 'email', 'form'],
    )
    assert.ok(checklist.items.every((item) => item.done === false))
    assert.ok(checklist.items.every((item) => item.href.startsWith('/')))
  })

  test('steps complete as the workspace gains records', async () => {
    const company = await h.request('/companies', { method: 'POST', json: { name: 'Checklist Co' } })
    assert.equal(company.status, 201)
    await h.request('/contacts', { method: 'POST', json: { firstName: 'Check', lastName: 'List' } })
    await h.request('/deals', { method: 'POST', json: { title: 'Checklist deal' } })

    const checklist = (await h.request('/checklist')).body
    const done = Object.fromEntries(checklist.items.map((item) => [item.key, item.done]))
    assert.equal(done.company, true)
    assert.equal(done.contact, true)
    assert.equal(done.deal, true)
    // No mail provider is configured in tests, and no teammate or form yet.
    assert.equal(done.email, false)
    assert.equal(done.teammate, false)
    assert.equal(done.form, false)
    assert.equal(checklist.completed, false)
  })

  test('dismissing hides it for good and is tenant-scoped', async () => {
    const dismissed = await h.request('/checklist/dismiss', { method: 'POST' })
    assert.equal(dismissed.status, 200)
    assert.equal((await h.request('/checklist')).body.dismissed, true)

    const row = h.one(`SELECT checklist_dismissed_at FROM workspaces WHERE id = ?`, (await h.me()).workspace.id)
    assert.ok(row.checklist_dismissed_at > 0, 'the dismissal is stored on the workspace')

    const other = userFixture()
    h.actAs(other)
    assert.equal((await h.request('/checklist')).body.dismissed, false, 'another workspace is unaffected')
    h.actAs(owner)
  })
})
