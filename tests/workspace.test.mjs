// Step 3 contract, over HTTP: the workspace comes from the server, `/me` reports
// the resolved role, and nothing the client sends can change which one is used.
import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createContact } from './support.mjs'

after(cleanup)

test('/me reports the server-resolved workspace and role', async () => {
  const result = await api('/me')
  assert.equal(result.status, 200)
  assert.match(result.body.workspace.id, /^ws-/, 'workspace id comes from the workspace table')
  assert.equal(result.body.workspace.role, 'owner')
  assert.equal(typeof result.body.workspace.name, 'string')
  assert.equal(result.headers.get('cache-control'), 'private, no-store')
})

test('a client-supplied workspace id is ignored, not honoured', async () => {
  const plain = await api('/me')
  const hints = await api('/me', {
    headers: {
      'x-workspace-id': 'ws-forged',
      'x-workspace': 'ws-forged',
      'x-workspaceid': 'ws-forged',
    },
  })
  assert.equal(hints.body.workspace.id, plain.body.workspace.id)
  assert.equal(hints.body.workspace.role, plain.body.workspace.role)

  const withQuery = await api('/me?workspaceId=ws-forged&workspace=ws-forged')
  assert.equal(withQuery.body.workspace.id, plain.body.workspace.id)
})

test('records are scoped to the resolved workspace, whatever the client asks for', async () => {
  const contactId = await createContact({ firstName: 'ScopeCheck' })

  const listed = await api('/contacts?q=ScopeCheck', { headers: { 'x-workspace-id': 'ws-forged' } })
  assert.equal(listed.status, 200)
  assert.ok(
    listed.body.items.some((contact) => contact.id === contactId),
    'the record is visible in the resolved workspace',
  )

  const foreign = await api(`/contacts/${contactId}`, { headers: { 'x-workspace-id': 'ws-forged' } })
  assert.equal(foreign.status, 200, 'the header cannot move the record out of scope')
  assert.equal(foreign.body.contact.id, contactId)
})
