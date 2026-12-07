// Invitations: create, preview, accept, and every refusal path — expired,
// reused, wrong email, and roles that may not invite.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { test } from 'node:test'

import { createHarness } from './support/worker.mjs'

const hashToken = (token) => createHash('sha256').update(token).digest('hex')

test('an owner invites a teammate, who previews and accepts the workspace', async () => {
  const h = await createHarness()
  const owner = await h.me()
  const invitee = { uid: 'invitee-1', email: 'invitee@example.test', name: 'Invitee One' }

  const created = await h.request('/invitations', { method: 'POST', json: { email: invitee.email, role: 'member' } })
  assert.equal(created.status, 201, JSON.stringify(created.body))
  assert.equal(created.body.invitation.email, invitee.email)
  assert.equal(created.body.invitation.role, 'member')
  assert.ok(created.body.token, 'the raw token is returned once')
  assert.ok(created.body.invitation.expiresAt > Date.now(), 'expires in the future')
  assert.equal(JSON.stringify(created.body).includes('token_hash'), false)

  // Public preview: no token needed, and it leaks nothing but the invitation.
  const preview = await h.request(`/invitations/${created.body.token}`, { token: null })
  assert.equal(preview.status, 200, JSON.stringify(preview.body))
  assert.equal(preview.body.workspaceName, owner.workspace.name)
  assert.equal(preview.body.role, 'member')
  assert.equal(preview.body.inviterName, 'Alex Morgan')
  assert.equal(preview.body.items, undefined)

  // Accepting as the invited person joins the same workspace.
  h.actAs(invitee)
  const accepted = await h.request(`/invitations/${created.body.token}/accept`, { method: 'POST' })
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
  assert.equal(accepted.body.workspace.id, owner.workspace.id)
  assert.equal(accepted.body.workspace.role, 'member')

  const me = await h.me()
  assert.equal(me.workspace.id, owner.workspace.id)
  assert.equal(me.workspace.role, 'member')

  const membership = h.one('SELECT role, status FROM memberships WHERE workspace_id = ? AND user_id = ?', owner.workspace.id, invitee.uid)
  assert.deepEqual({ ...membership }, { role: 'member', status: 'active' })
})

test('a token is single use', async () => {
  const h = await createHarness()
  await h.me()
  const created = await h.request('/invitations', { method: 'POST', json: { email: 'once@example.test', role: 'viewer' } })
  assert.equal(created.status, 201)

  h.actAs({ uid: 'once', email: 'once@example.test', name: 'Once' })
  assert.equal((await h.request(`/invitations/${created.body.token}/accept`, { method: 'POST' })).status, 200)

  const again = await h.request(`/invitations/${created.body.token}/accept`, { method: 'POST' })
  assert.equal(again.status, 409)
  assert.equal(again.body.error, 'invitation_used')

  const preview = await h.request(`/invitations/${created.body.token}`, { token: null })
  assert.equal(preview.status, 409, 'a used link no longer previews')
})

test('an expired invitation is refused', async () => {
  const h = await createHarness()
  const owner = await h.me()
  const token = randomUUID()
  const now = Date.now()
  h.db.sqlite
    .prepare(
      `INSERT INTO invitations (id, workspace_id, email, role, token_hash, status, expires_at, invited_by, created_at)
       VALUES ('inv-expired', ?, 'late@example.test', 'member', ?, 'pending', ?, 'local-user', ?)`,
    )
    .run(owner.workspace.id, hashToken(token), now - 1000, now - 8 * 86_400_000)

  h.actAs({ uid: 'late', email: 'late@example.test', name: 'Late' })
  const accepted = await h.request(`/invitations/${token}/accept`, { method: 'POST' })
  assert.equal(accepted.status, 409)
  assert.equal(accepted.body.error, 'invitation_expired')

  const preview = await h.request(`/invitations/${token}`, { token: null })
  assert.equal(preview.status, 409)
  assert.equal(preview.body.error, 'invitation_expired')
})

test('an invitation cannot be accepted by a different email', async () => {
  const h = await createHarness()
  await h.me()
  const created = await h.request('/invitations', { method: 'POST', json: { email: 'intended@example.test', role: 'member' } })

  h.actAs({ uid: 'someone-else', email: 'someone-else@example.test', name: 'Someone Else' })
  const denied = await h.request(`/invitations/${created.body.token}/accept`, { method: 'POST' })
  assert.equal(denied.status, 403)
  assert.equal(denied.body.error, 'forbidden')

  // The caller still has their own auto-provisioned workspace; what matters is
  // that they were not added to the inviter's.
  const membership = h.one(
    'SELECT COUNT(*) AS n FROM memberships m JOIN invitations i ON i.workspace_id = m.workspace_id WHERE m.user_id = ? AND i.token_hash = ?',
    'someone-else',
    hashToken(created.body.token),
  )
  assert.equal(membership.n, 0, 'no membership was created')
})

test('only owners and admins may invite, and the owner role is not invitable', async () => {
  const h = await createHarness()
  const owner = await h.me()

  h.setRole('member')
  const denied = await h.request('/invitations', { method: 'POST', json: { email: 'x@example.test', role: 'member' } })
  assert.equal(denied.status, 403)

  h.setRole('viewer')
  assert.equal((await h.request('/invitations', { method: 'POST', json: { email: 'x@example.test' } })).status, 403)

  h.setRole('owner')
  const ownerRole = await h.request('/invitations', { method: 'POST', json: { email: 'new-owner@example.test', role: 'owner' } })
  assert.equal(ownerRole.status, 400, 'an invitation can never grant ownership')
  assert.equal(ownerRole.body.error, 'validation_error')

  const badEmail = await h.request('/invitations', { method: 'POST', json: { email: 'not-an-email', role: 'member' } })
  assert.equal(badEmail.status, 400)

  // Nobody can invite an existing active member.
  const duplicate = await h.request('/invitations', { method: 'POST', json: { email: 'alex@yourcompany.com', role: 'member' } })
  assert.equal(duplicate.status, 409)
  assert.equal(duplicate.body.error, 'already_member')
  assert.ok(owner.workspace.id)
})

test('the pending list is owner/admin only and hides the hashes', async () => {
  const h = await createHarness()
  await h.me()
  await h.request('/invitations', { method: 'POST', json: { email: 'listed@example.test', role: 'admin' } })

  const list = await h.request('/invitations')
  assert.equal(list.status, 200)
  assert.equal(list.body.items.length, 1)
  assert.equal(list.body.items[0].email, 'listed@example.test')
  assert.equal(JSON.stringify(list.body).includes('token'), false, 'no token or hash is listed')

  h.setRole('member')
  assert.equal((await h.request('/invitations')).status, 403)
})
