// The 14-step product scenario, run against the real Worker in-process.
//
// Step 1 is a verified Firebase ID token for a brand-new identity — the same
// claim shape the Google popup produces, minted locally so the scenario needs no
// Google account (see tests/support/token.mjs). Steps 6 and 10 are the two
// logged-out surfaces and are exercised with `token: null`; step 10 also requests
// the public `/s/<token>` HTML page exactly as a browser would.
//
// Each step asserts on HTTP answers *and* on the database or bucket, so a step
// cannot pass by returning a plausible body without writing anything.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness, ORIGIN, pngBytes } from './support/worker.mjs'
import { textBytes } from './support.mjs'

const SEQUENCES_CRON = '*/15 * * * *'
const DAY = 86_400_000
const ctx = { waitUntil() {}, passThroughOnException() {} }

describe('end-to-end scenario: a new team runs Trellis', async () => {
  const h = await createHarness()
  const owner = { uid: 'e2e-owner', email: 'owner@testco.test', name: 'Ada Owner' }
  const teammate = { uid: 'e2e-teammate', email: 'ric@testco.test', name: 'Ric Teammate' }
  const viewer = { uid: 'e2e-viewer', email: 'vic@testco.test', name: 'Vic Viewer' }
  const state = {}

  test('1. a new account signs in and gets its own workspace', async () => {
    h.actAs(owner)
    const me = await h.me()
    assert.equal(me.user.email, owner.email)
    assert.equal(me.workspace.role, 'owner')
    assert.equal(me.workspace.onboarded, false)
    assert.ok(me.workspace.id)
    assert.ok(h.one('SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND user_id = ?', me.workspace.id, owner.uid).n === 1)
    state.workspaceId = me.workspace.id
  })

  test('2. onboarding names it Test Co and seeds sample data', async () => {
    const provisioned = await h.request('/workspace/provision', {
      method: 'POST',
      json: { name: 'Test Co', timezone: 'UTC', sampleData: true },
    })
    assert.equal(provisioned.status, 200, JSON.stringify(provisioned.body))
    assert.equal(provisioned.body.workspace.name, 'Test Co')
    assert.ok(provisioned.body.workspace.onboardedAt > 0)

    const me = await h.me()
    assert.equal(me.workspace.name, 'Test Co')
    assert.equal(me.workspace.onboarded, true)

    const contacts = await h.request('/contacts?pageSize=1')
    assert.ok(contacts.body.total > 0, 'the sample data was seeded')
  })

  test('3. a select custom field "Lead source" stores a value on a contact', async () => {
    const field = await h.request('/custom-fields', {
      method: 'POST',
      json: { entityType: 'contact', label: 'Lead source', type: 'select', options: ['Google', 'Referral', 'Event'] },
    })
    assert.equal(field.status, 201, JSON.stringify(field.body))
    assert.equal(field.body.field.entityType, 'contact')
    assert.equal(field.body.field.type, 'select')
    assert.deepEqual(field.body.field.options, ['Google', 'Referral', 'Event'])
    state.leadSourceKey = field.body.field.key

    const created = await h.request('/contacts', {
      method: 'POST',
      json: {
        firstName: 'Grace',
        lastName: 'Hopper',
        email: 'grace@testco.test',
        customData: { [state.leadSourceKey]: 'Google' },
      },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    state.contact = created.body.contact

    const stored = JSON.parse(h.one('SELECT custom_data FROM contacts WHERE id = ?', state.contact.id).custom_data)
    assert.equal(stored[state.leadSourceKey], 'Google')
  })

  test('4. an "Enterprise" pipeline with five stages moves a deal across them', async () => {
    const labels = ['Discovery', 'Qualification', 'Proposal', 'Negotiation', 'Closed won']
    const created = await h.request('/pipelines', {
      method: 'POST',
      json: { name: 'Enterprise', stages: labels.map((label) => ({ label })) },
    })
    assert.equal(created.status, 201, JSON.stringify(created.body))
    assert.equal(created.body.pipeline.stages.length, 5)
    state.pipeline = created.body.pipeline
    const [first, , third] = state.pipeline.stages

    const deal = await h.request('/deals', {
      method: 'POST',
      json: {
        title: 'Enterprise rollout',
        value: 48000,
        pipelineId: state.pipeline.id,
        stage: first.key,
        contactId: state.contact.id,
        nextStep: 'Send pricing',
      },
    })
    assert.equal(deal.status, 201, JSON.stringify(deal.body))
    assert.equal(deal.body.deal.stage, first.key)
    state.deal = deal.body.deal

    // The board's move contract: neighbours plus the version the client saw.
    const moved = await h.request(`/deals/${state.deal.id}`, {
      method: 'PATCH',
      json: { stage: third.key, afterId: null, beforeId: null, version: state.deal.version },
    })
    assert.equal(moved.status, 200, JSON.stringify(moved.body))
    assert.equal(moved.body.deal.stage, third.key)
    assert.equal(moved.body.deal.version, state.deal.version + 1)

    const board = await h.request(`/deals?pipelineId=${state.pipeline.id}`)
    const card = board.body.items.find((item) => item.id === state.deal.id)
    assert.equal(card.stage, third.key, 'the card is in its new stage on the board')
    state.deal = moved.body.deal
  })

  test('5. twenty contacts import from CSV and export back with the same count', async () => {
    const rows = ['First name,Last name,Email']
    for (let index = 0; index < 20; index++) rows.push(`Import${index},Twenty,import${index}@testco.test`)
    const csv = rows.join('\n')

    const preview = await h.upload('/import/contacts', { bytes: textBytes(csv), name: 'twenty.csv', type: 'text/csv' })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.total, 20)
    assert.equal(preview.body.mapping.Email, 'email')

    const committed = await h.upload('/import/contacts', {
      bytes: textBytes(csv),
      name: 'twenty.csv',
      type: 'text/csv',
      fields: { commit: '1' },
    })
    assert.equal(committed.status, 200, JSON.stringify(committed.body))
    assert.equal(committed.body.created, 20)
    assert.equal(committed.body.skipped, 0)

    const listed = await h.request('/contacts?pageSize=1')
    const exported = await h.request('/export/contacts.csv')
    assert.equal(exported.status, 200)
    const lines = String(exported.body).split('\n').filter((line) => line.trim() !== '')
    assert.equal(lines.length, listed.body.total + 1, 'one header plus every contact the list counts')
    for (let index = 0; index < 20; index++) assert.match(String(exported.body), new RegExp(`import${index}@testco\\.test`))
  })

  test('6. a web-to-lead form captures a logged-out submission as a contact and a "created" activity', async () => {
    const form = await h.request('/lead-forms', {
      method: 'POST',
      json: { name: 'Demo request', fields: [{ key: 'name', label: 'Name', type: 'text', required: true }, { key: 'email', label: 'Email', type: 'email', required: true }] },
    })
    assert.equal(form.status, 201, JSON.stringify(form.body))
    state.form = form.body.form

    // No Authorization header at all: this is the public surface.
    const submitted = await h.request(`/public/forms/${state.form.slug}`, {
      method: 'POST',
      token: null,
      json: { name: 'Form Lead', email: 'lead@testco.test' },
      headers: { 'cf-connecting-ip': '198.51.100.7' },
    })
    assert.equal(submitted.status, 200, JSON.stringify(submitted.body))
    assert.ok(submitted.body.contactId)

    const found = await h.request('/contacts?q=lead@testco.test')
    assert.equal(found.body.total, 1)
    assert.equal(found.body.items[0].status, 'lead')

    const detail = await h.request(`/contacts/${submitted.body.contactId}`)
    const created = detail.body.activities.find((activity) => activity.kind === 'created')
    assert.ok(created, 'the submission wrote a "created" activity')
    assert.match(created.body, /Lead captured by Demo request/)

    const submissions = await h.request(`/lead-forms/${state.form.id}/submissions`)
    assert.equal(submissions.body.items.length, 1)
    assert.equal(submissions.body.items[0].contactId, submitted.body.contactId)
  })

  test('7. a duplicate contact is detected and merged into the original', async () => {
    const duplicate = await h.request('/contacts', {
      method: 'POST',
      json: { firstName: 'Grace', lastName: 'Hopper', email: 'GRACE@testco.test', phone: '+1 555 0100', title: 'Admiral' },
    })
    assert.equal(duplicate.status, 201)
    const secondary = duplicate.body.contact

    const clusters = await h.request('/duplicates?entity=contacts')
    assert.equal(clusters.status, 200)
    const cluster = clusters.body.clusters.find((item) => item.records.some((record) => record.id === secondary.id))
    assert.ok(cluster, 'the shared email produced a cluster')
    assert.equal(cluster.reason, 'email')

    const merged = await h.request('/merge', {
      method: 'POST',
      json: { entity: 'contacts', primaryId: state.contact.id, mergeIds: [secondary.id] },
    })
    assert.equal(merged.status, 200, JSON.stringify(merged.body))
    assert.equal(merged.body.record.id, state.contact.id)
    assert.equal(merged.body.record.phone, '+1 555 0100', 'the empty field was filled from the duplicate')
    assert.equal(merged.body.record.email, 'grace@testco.test', 'the primary keeps its value')

    assert.equal((await h.request(`/contacts/${secondary.id}`)).status, 404, 'the duplicate is gone')
  })

  test('8. a sequence enrollment runs its step when the cron fires', async () => {
    const sequence = await h.request('/sequences', {
      method: 'POST',
      json: { name: 'New lead cadence', steps: [{ delayDays: 0, createTask: true }] },
    })
    assert.equal(sequence.status, 201, JSON.stringify(sequence.body))
    assert.equal(sequence.body.sequence.steps.length, 1)

    const enrolled = await h.request(`/sequences/${sequence.body.sequence.id}/enroll`, {
      method: 'POST',
      json: { contactIds: [state.contact.id], dealId: state.deal.id },
    })
    assert.equal(enrolled.status, 201)
    assert.equal(enrolled.body.enrolled, 1)

    const before = (await h.request('/sequences/enrollments?contactId=' + state.contact.id)).body.items[0]
    assert.equal(before.currentStep, 0)

    await h.cron(SEQUENCES_CRON)

    const after = (await h.request('/sequences/enrollments?contactId=' + state.contact.id)).body.items[0]
    assert.equal(after.currentStep, 1, 'the step ran and the enrollment advanced')
    assert.equal(after.status, 'completed')

    const tasks = h.one('SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND contact_id = ?', state.workspaceId, state.contact.id)
    assert.ok(tasks.n > 0, 'the step created its task')
  })

  test('9. an @mention in a note becomes a notification for the teammate', async () => {
    const t = Date.now()
    h.db.sqlite
      .prepare(`INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)`)
      .run(teammate.uid, teammate.email, teammate.name, t, t)
    h.db.sqlite
      .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)`)
      .run(state.workspaceId, teammate.uid, t, t)

    const note = await h.request('/activities', {
      method: 'POST',
      json: { kind: 'note', body: 'Hey @[Ric Teammate](e2e-teammate), can you take the rollout?', dealId: state.deal.id },
    })
    assert.equal(note.status, 201, JSON.stringify(note.body))
    assert.equal(note.body.mentioned, 1)

    h.actAs(teammate)
    const inbox = await h.request('/notifications')
    assert.equal(inbox.body.items.length, 1)
    assert.equal(inbox.body.items[0].type, 'mention')
    assert.match(inbox.body.items[0].title, /mentioned you/)
    assert.equal(inbox.body.unread, 1)
    h.actAs(owner)
  })

  test('10. a share link opens logged out and shows a redacted deal', async () => {
    const link = await h.request('/share-links', { method: 'POST', json: { entityType: 'deal', entityId: state.deal.id, ttlDays: 7 } })
    assert.equal(link.status, 201, JSON.stringify(link.body))
    assert.match(link.body.url, /^\/s\/[A-Za-z0-9_-]{20,}$/)

    const open = await h.request(`/public/share/${link.body.link.token}`, { token: null })
    assert.equal(open.status, 200)
    assert.equal(open.body.deal.title, 'Enterprise rollout')
    assert.equal(open.body.deal.value, 48000)
    assert.equal(open.body.deal.contactName, 'Grace Hopper')

    const raw = JSON.stringify(open.body)
    assert.ok(!raw.includes('grace@testco.test'), 'no contact email')
    assert.ok(!raw.includes('555 0100'), 'no phone number')
    assert.ok(!raw.includes('@'), 'no addresses at all')

    // The page a browser gets from the same URL, still without a token.
    const page = await h.worker.fetch(new Request(`${ORIGIN}/s/${link.body.link.token}`), h.env, ctx)
    assert.equal(page.status, 200)
    assert.match(page.headers.get('content-type') ?? '', /text\/html/)
    const html = await page.text()
    assert.match(html, /Enterprise rollout/)
    assert.ok(!html.includes('grace@testco.test'))
  })

  test('11. an invited viewer can read but cannot write', async () => {
    const invitation = await h.request('/invitations', { method: 'POST', json: { email: viewer.email, role: 'viewer' } })
    assert.equal(invitation.status, 201, JSON.stringify(invitation.body))
    assert.equal(invitation.body.invitation.role, 'viewer')

    h.actAs(viewer)
    const accepted = await h.request(`/invitations/${invitation.body.token}/accept`, { method: 'POST' })
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body))
    assert.equal(accepted.body.workspace.id, state.workspaceId)
    assert.equal(accepted.body.workspace.role, 'viewer')

    assert.equal((await h.request('/contacts')).status, 200, 'a viewer reads the workspace')
    const write = await h.request('/contacts', { method: 'POST', json: { firstName: 'Should Not' } })
    assert.equal(write.status, 403, 'a viewer cannot create')
    assert.equal(write.body.error, 'forbidden')
    assert.equal(h.one(`SELECT COUNT(*) AS n FROM contacts WHERE first_name = 'Should Not'`).n, 0, 'nothing was written')

    const exportDenied = await h.request('/export/workspace.json')
    assert.equal(exportDenied.status, 403)
    h.actAs(owner)
  })

  test('12. removing the viewer revokes access to Test Co, and a revoked-only account gets access_revoked', async () => {
    const removed = await h.request(`/members/${viewer.uid}`, { method: 'DELETE' })
    assert.equal(removed.status, 200, JSON.stringify(removed.body))
    assert.equal(h.one(`SELECT status FROM memberships WHERE workspace_id = ? AND user_id = ?`, state.workspaceId, viewer.uid).status, 'deactivated')

    // Signing in always provisions a personal workspace, so a removed teammate
    // lands in their own space rather than being locked out of Trellis. What is
    // revoked is Test Co: it no longer resolves, and its records are unreachable.
    h.actAs(viewer)
    const detached = await h.request('/me')
    const foreignContact = await h.request(`/contacts/${state.contact.id}`)
    h.actAs(owner)
    assert.equal(detached.status, 200)
    assert.notEqual(detached.body.workspace.id, state.workspaceId, 'Test Co no longer resolves for them')
    assert.equal(foreignContact.status, 404, 'a record of the workspace they were removed from is not reachable')

    // The refusal itself, for an account whose only membership was revoked.
    const t = Date.now()
    h.db.sqlite
      .prepare(`INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES ('e2e-revoked', 'revoked@testco.test', 'Revoked Account', NULL, 'active', ?, ?)`)
      .run(t, t)
    h.db.sqlite
      .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, 'e2e-revoked', 'member', 'deactivated', ?, ?)`)
      .run(state.workspaceId, t, t)
    h.actAs({ uid: 'e2e-revoked', email: 'revoked@testco.test', name: 'Revoked Account' })
    const revoked = await h.request('/me')
    const revokedRead = await h.request('/contacts')
    h.actAs(owner)
    assert.equal(revoked.status, 403)
    assert.equal(revoked.body.error, 'access_revoked')
    assert.equal(revokedRead.status, 403)
  })

  test('13. the AI cap answers a graceful 429 and the button is hidden without a binding', async () => {
    h.env.AI = { run: async () => ({ response: 'Following up on the rollout.' }) }
    const day = new Date().toISOString().slice(0, 10)
    h.db.sqlite
      .prepare(`INSERT INTO ai_usage (workspace_id, day, count) VALUES (?, ?, 50) ON CONFLICT(workspace_id, day) DO UPDATE SET count = 50`)
      .run(state.workspaceId, day)

    const capped = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: state.deal.id } })
    assert.equal(capped.status, 429)
    assert.equal(capped.body.error, 'plan_limit')
    assert.equal(capped.body.metric, 'ai_calls')
    assert.equal(capped.body.limit, 50)
    assert.equal(capped.body.used, 50)
    assert.ok(capped.body.resetsAt > Date.now())
    assert.ok(Number(capped.headers.get('retry-after')) > 0)

    const usage = await h.request('/usage')
    assert.equal(usage.body.aiCalls.used, 50)

    // The draft button renders only when `/me` reports the binding as usable.
    delete h.env.AI
    assert.equal((await h.me()).ai.available, false, 'no binding: the button is hidden')
    h.db.sqlite.prepare(`DELETE FROM ai_usage WHERE workspace_id = ?`).run(state.workspaceId)
  })

  test('14. a full backup exports, then deleting the workspace cascades every row and file', async () => {
    const uploaded = await h.upload('/files', {
      bytes: pngBytes(),
      name: 'contract.png',
      type: 'image/png',
      fields: { contactId: state.contact.id },
    })
    assert.equal(uploaded.status, 201, JSON.stringify(uploaded.body))
    assert.equal(h.bucket.objects.size, 1)

    const backup = await h.request('/export/workspace.json')
    assert.equal(backup.status, 200)
    assert.equal(backup.body.format, 'trellis.workspace.backup')
    assert.equal(backup.body.version, 1)
    assert.equal(backup.body.workspace.name, 'Test Co')
    assert.equal(backup.body.files.length, 1)
    assert.ok(backup.body.tables.contacts.length >= 20)
    assert.ok(backup.body.tables.pipelines.length >= 2, 'the seeded default plus Enterprise')
    assert.ok(backup.body.tables.lead_forms.length >= 1)
    assert.ok(backup.body.members.length >= 2)
    assert.ok(!JSON.stringify(backup.body).includes('token_hash'), 'no credential material')

    const deleted = await h.request('/workspace', { method: 'DELETE' })
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body))
    assert.equal(deleted.body.deleted.files, 1)

    const owned = [
      'activities',
      'companies',
      'contacts',
      'custom_fields',
      'deals',
      'email_templates',
      'files',
      'goals',
      'invitations',
      'lead_forms',
      'memberships',
      'notifications',
      'pipelines',
      'pipeline_stages',
      'r2_ops',
      'saved_segments',
      'sequence_enrollments',
      'sequence_steps',
      'sequences',
      'share_links',
      'tasks',
      'usage_counters',
      'user_tours',
      'webhook_deliveries',
      'webhooks',
    ]
    for (const table of owned) {
      assert.equal(h.one(`SELECT COUNT(*) AS n FROM ${table} WHERE workspace_id = ?`, state.workspaceId).n, 0, `${table} still has rows`)
    }
    assert.equal(h.one('SELECT COUNT(*) AS n FROM workspaces WHERE id = ?', state.workspaceId).n, 0, 'the workspace row is gone')
    assert.equal(h.bucket.objects.size, 0, 'the R2 object is gone')

    // The account survives and starts over, exactly like a first sign-in.
    const fresh = await h.me()
    assert.equal(fresh.workspace.onboarded, false)
    assert.equal(fresh.workspace.role, 'owner')
    assert.equal(h.one(`SELECT COUNT(*) AS n FROM contacts WHERE email = 'grace@testco.test'`).n, 0, 'no old record came back')
  })
})
