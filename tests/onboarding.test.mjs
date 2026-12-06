// /onboarding: the workspace gate state, the provision call, the sample-data
// choice and the invitations sent in the same request.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'

test('a new workspace starts un-onboarded with sample data already in place', async () => {
  const h = await createHarness()
  const me = await h.me()

  assert.equal(me.workspace.onboarded, false, 'the gate sends the owner to /onboarding')
  assert.equal(me.workspace.role, 'owner')
  assert.ok(me.workspace.seededAt, 'provisioning seeds, so the app is never empty on arrival')
  assert.match(me.workspace.timezone, /^[A-Za-z_/+-]+$/)
})

test('provision renames the workspace, keeps sample data and invites teammates', async () => {
  const h = await createHarness()
  await h.me()

  const created = await h.request('/workspace/provision', {
    method: 'POST',
    json: {
      name: 'Acme Growth',
      timezone: 'Europe/Berlin',
      sampleData: true,
      invites: [
        { email: 'ada@acme.test', role: 'member' },
        { email: 'grace@acme.test', role: 'viewer' },
      ],
    },
  })
  assert.equal(created.status, 200, JSON.stringify(created.body))
  assert.equal(created.body.workspace.name, 'Acme Growth')
  assert.equal(created.body.workspace.timezone, 'Europe/Berlin')
  assert.ok(created.body.workspace.onboardedAt)
  assert.equal(created.body.invitations.length, 2)
  assert.ok(created.body.invitations.every((invite) => invite.token), 'each invitation returns its link token once')

  const me = await h.me()
  assert.equal(me.workspace.onboarded, true, 'finishing onboarding opens the app')
  assert.equal(me.workspace.name, 'Acme Growth')
  assert.equal(me.workspace.timezone, 'Europe/Berlin')

  const contacts = await h.request('/contacts?pageSize=1')
  assert.equal(contacts.status, 200)
  assert.ok(contacts.body.total > 0, 'sample data is kept when the toggle is on')

  const pending = await h.request('/invitations')
  assert.equal(pending.status, 200)
  assert.deepEqual(
    pending.body.items.map((item) => [item.email, item.role]).sort(),
    [
      ['ada@acme.test', 'member'],
      ['grace@acme.test', 'viewer'],
    ],
  )
})

test('turning sample data off leaves an empty workspace that is still onboarded', async () => {
  const h = await createHarness()
  h.actAs({ uid: 'empty-owner', email: 'empty@example.test', name: 'Empty Owner' })
  await h.me()

  const created = await h.request('/workspace/provision', {
    method: 'POST',
    json: { name: 'Fresh Start', timezone: 'UTC', sampleData: false, invites: [] },
  })
  assert.equal(created.status, 200, JSON.stringify(created.body))

  const contacts = await h.request('/contacts')
  assert.equal(contacts.status, 200)
  assert.equal(contacts.body.total, 0, 'nothing is seeded')

  const me = await h.me()
  assert.equal(me.workspace.onboarded, true)
  assert.equal(me.workspace.seededAt, null, 'an empty workspace is not marked as seeded')
})

test('provision validates the name and the timezone, and is refused to viewers', async () => {
  const h = await createHarness()
  await h.me()

  const blank = await h.request('/workspace/provision', { method: 'POST', json: { name: '   ' } })
  assert.equal(blank.status, 400)
  assert.equal(blank.body.error, 'validation_error')
  assert.ok(blank.body.fields.name)

  const badZone = await h.request('/workspace/provision', {
    method: 'POST',
    json: { name: 'Acme', timezone: 'Mars/Olympus_Mons' },
  })
  assert.equal(badZone.status, 400)
  assert.ok(badZone.body.fields.timezone)

  const tooMany = await h.request('/workspace/provision', {
    method: 'POST',
    json: { name: 'Acme', invites: Array.from({ length: 11 }, (_, i) => ({ email: `p${i}@acme.test` })) },
  })
  assert.equal(tooMany.status, 400)
  assert.ok(tooMany.body.fields.invites)

  h.setRole('viewer')
  const denied = await h.request('/workspace/provision', { method: 'POST', json: { name: 'Acme' } })
  assert.equal(denied.status, 403, 'viewers cannot set a workspace up')
})
