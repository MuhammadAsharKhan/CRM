// Automation: email templates with merge tags, cadences executed by cron,
// auto-stop on replies and closed deals, deal rotting and @mention notifications.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const DAY = 86_400_000
const SEQUENCES_CRON = '*/15 * * * *'
const ROTTING_CRON = '0 7 * * *'

describe('automation', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()
  const workspaceId = (await h.me()).workspace.id

  const contact = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.test' } })).body.contact
  const deal = (
    await h.request('/deals', { method: 'POST', json: { title: 'Difference <engine>', value: 5000, contactId: contact.id } })
  ).body.deal

  const template = (
    await h.request('/email-templates', {
      method: 'POST',
      json: { name: 'Intro', subject: 'Hi {{first_name}}', body: 'Hello {{first_name}},\n\n{{deal_title}} is worth {{deal_value}}.' },
    })
  ).body.template

  test('a template renders real values server-side and escapes HTML', async () => {
    assert.equal(template.subject, 'Hi {{first_name}}', 'the template keeps its tags')
    const preview = await h.request(`/email-templates/${template.id}/preview`, { method: 'POST', json: { contactId: contact.id, dealId: deal.id } })
    assert.equal(preview.status, 200)
    assert.equal(preview.body.subject, 'Hi Ada')
    assert.match(preview.body.text, /Difference <engine> is worth 5000\./)
    assert.match(preview.body.html, /&lt;engine&gt;/, 'the deal title is escaped')
    assert.match(preview.body.html, /<p>/, 'blank lines become paragraphs')
  })

  test('sending without a provider returns a mailto draft instead of failing', async () => {
    const response = await h.request(`/email-templates/${template.id}/send`, { method: 'POST', json: { contactId: contact.id, dealId: deal.id } })
    assert.equal(response.status, 200)
    assert.equal(response.body.sent, false)
    assert.match(response.body.mailto, /^mailto:/)
    assert.equal(response.body.subject, 'Hi Ada')
  })

  test('templates are a settings-level resource', async () => {
    h.setRole('viewer')
    const denied = await h.request('/email-templates', { method: 'POST', json: { name: 'Nope', subject: 's', body: 'b' } })
    assert.equal(denied.status, 403)
    h.setRole('owner')

    const bad = await h.request('/email-templates', { method: 'POST', json: { name: 'Missing body', subject: 's' } })
    assert.equal(bad.status, 400)
    assert.ok(bad.body.fields.body)
  })

  test('a cadence runs its steps and completes', async () => {
    const sequence = (
      await h.request('/sequences', {
        method: 'POST',
        json: {
          name: 'Follow up',
          steps: [
            { delayDays: 0, createTask: true },
            { delayDays: 2, templateId: template.id },
          ],
        },
      })
    ).body.sequence
    assert.equal(sequence.steps.length, 2)
    assert.equal(sequence.activeCount, 0)

    const enrolled = await h.request(`/sequences/${sequence.id}/enroll`, { method: 'POST', json: { contactIds: [contact.id], dealId: deal.id } })
    assert.equal(enrolled.status, 201)
    assert.equal(enrolled.body.enrolled, 1)

    const again = await h.request(`/sequences/${sequence.id}/enroll`, { method: 'POST', json: { contactIds: [contact.id] } })
    assert.equal(again.body.enrolled, 0, 'an active enrollment is not duplicated')
    assert.equal(again.body.skipped, 1)

    const before = (await h.request(`/sequences/enrollments?contactId=${contact.id}`)).body.items[0]
    assert.equal(before.status, 'active')
    assert.equal(before.currentStep, 0)
    assert.ok(before.nextRunAt <= Date.now() + 1000, 'a zero-day first step is due immediately')

    await h.cron(SEQUENCES_CRON)

    const tasks = await h.request(`/tasks?contactId=${contact.id}`)
    assert.ok(tasks.body.items.some((task) => task.title.includes('follow up with Ada Lovelace')), 'the task step ran')

    const afterFirst = (await h.request(`/sequences/enrollments?contactId=${contact.id}`)).body.items[0]
    assert.equal(afterFirst.currentStep, 1)
    assert.equal(afterFirst.status, 'active')
    assert.ok(Math.abs(afterFirst.nextRunAt - (Date.now() + 2 * DAY)) < 5000, 'the next step waits its delay')

    // Force the next step due and run the same job again.
    h.db.sqlite.prepare('UPDATE sequence_enrollments SET next_run_at = ? WHERE id = ?').run(Date.now() - 1000, afterFirst.id)
    await h.cron(SEQUENCES_CRON)

    const finished = (await h.request(`/sequences/enrollments?contactId=${contact.id}`)).body.items[0]
    assert.equal(finished.status, 'completed')
    assert.equal(finished.currentStep, 2)
    assert.equal(finished.nextRunAt, null)

    const detail = await h.request(`/contacts/${contact.id}`)
    const sent = detail.body.activities.find((activity) => activity.kind === 'email' && activity.direction === 'out')
    assert.ok(sent, 'the email step logged an outbound activity')
    assert.match(sent.body, /Hi Ada/)
  })

  test('the cron job is safe to re-run', async () => {
    await h.cron(SEQUENCES_CRON)
    await h.cron(SEQUENCES_CRON)
    const detail = await h.request(`/contacts/${contact.id}`)
    const outbound = detail.body.activities.filter((activity) => activity.kind === 'email' && activity.direction === 'out')
    assert.equal(outbound.length, 1, 'a completed cadence never sends twice')
  })

  test('a reply stops the contact’s live cadences', async () => {
    const sequence = (
      await h.request('/sequences', { method: 'POST', json: { name: 'Reply test', steps: [{ delayDays: 1, createTask: true }] } })
    ).body.sequence
    const replyContact = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Grace', lastName: 'Hopper', email: 'grace@example.test' } })).body.contact
    await h.request(`/sequences/${sequence.id}/enroll`, { method: 'POST', json: { contactIds: [replyContact.id] } })

    const reply = await h.request('/activities', { method: 'POST', json: { kind: 'email', direction: 'in', body: 'Thanks, not now', contactId: replyContact.id } })
    assert.equal(reply.status, 201)
    assert.equal(reply.body.activity.direction, 'in')

    const enrollment = (await h.request(`/sequences/enrollments?contactId=${replyContact.id}`)).body.items[0]
    assert.equal(enrollment.status, 'stopped')
    assert.equal(enrollment.stoppedReason, 'The contact replied')
  })

  test('closing a deal stops its cadences', async () => {
    const sequence = (await h.request('/sequences', { method: 'POST', json: { name: 'Deal test', steps: [{ delayDays: 3, createTask: true }] } })).body.sequence
    const liveDeal = (await h.request('/deals', { method: 'POST', json: { title: 'Closing soon', value: 1000 } })).body.deal
    await h.request(`/sequences/${sequence.id}/enroll`, { method: 'POST', json: { contactIds: [contact.id], dealId: liveDeal.id } })

    const closed = await h.request(`/deals/${liveDeal.id}`, { method: 'PATCH', json: { stage: 'won' } })
    assert.equal(closed.status, 200)

    const enrollment = (await h.request(`/sequences/enrollments?dealId=${liveDeal.id}`)).body.items[0]
    assert.equal(enrollment.status, 'stopped')
    assert.equal(enrollment.stoppedReason, 'The deal closed')
  })

  test('rotting deals are flagged once and notify the assignee', async () => {
    const settings = await h.request('/workspace/automation', { method: 'PATCH', json: { rotDays: 7 } })
    assert.equal(settings.status, 200)
    assert.equal(settings.body.rotDays, 7)
    const invalid = await h.request('/workspace/automation', { method: 'PATCH', json: { rotDays: 0 } })
    assert.equal(invalid.status, 400)

    const stale = (
      await h.request('/deals', {
        method: 'POST',
        json: { title: 'Gone quiet', value: 2000, nextStep: 'Send the proposal', nextStepAt: Date.now() - DAY, assigneeId: owner.uid },
      })
    ).body.deal
    assert.equal(stale.nextStep, 'Send the proposal')
    // Both the deal and the "created" activity it logged are old.
    h.db.sqlite.prepare('UPDATE deals SET updated_at = ? WHERE id = ?').run(Date.now() - 30 * DAY, stale.id)
    h.db.sqlite.prepare('UPDATE activities SET created_at = ? WHERE deal_id = ?').run(Date.now() - 30 * DAY, stale.id)

    const fresh = (
      await h.request('/deals', { method: 'POST', json: { title: 'Recently touched', value: 900, nextStepAt: Date.now() - DAY } })
    ).body.deal

    await h.cron(ROTTING_CRON)

    const list = await h.request('/deals?view=list&rotting=1')
    const ids = list.body.items.map((item) => item.id)
    assert.ok(ids.includes(stale.id), 'the stale deal is flagged')
    assert.ok(!ids.includes(fresh.id), 'a recently updated deal is not')

    const detail = await h.request(`/deals/${stale.id}`)
    assert.equal(detail.body.deal.rotting, true)

    const inbox = await h.request('/notifications')
    const rotting = inbox.body.items.filter((item) => item.type === 'rotting')
    assert.equal(rotting.length, 1, 'the assignee was notified')
    assert.equal(inbox.body.unread, 1)
    assert.match(rotting[0].link, new RegExp(stale.id))

    await h.cron(ROTTING_CRON)
    assert.equal((await h.request('/notifications')).body.items.filter((item) => item.type === 'rotting').length, 1, 're-running does not notify twice')

    // A new activity is attention: the deal is no longer rotting.
    await h.request('/activities', { method: 'POST', json: { kind: 'note', body: 'Called them', dealId: stale.id } })
    assert.equal((await h.request(`/deals/${stale.id}`)).body.deal.rotting, false)
  })

  test('an @mention notifies the mentioned member within one poll', async () => {
    h.db.sqlite
      .prepare(`INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES ('user-mention', 'mia@example.test', 'Mia Member', NULL, 'active', ?, ?)`)
      .run(Date.now(), Date.now())
    h.db.sqlite
      .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, 'user-mention', 'member', 'active', ?, ?)`)
      .run(workspaceId, Date.now(), Date.now())

    const posted = await h.request('/activities', {
      method: 'POST',
      json: { kind: 'note', body: 'Hey @[Mia Member](user-mention), can you take this?', contactId: contact.id },
    })
    assert.equal(posted.status, 201)
    assert.equal(posted.body.mentioned, 1)

    const mia = userFixture({ uid: 'user-mention', email: 'mia@example.test', name: 'Mia Member' })
    h.actAs(mia)
    const firstPoll = await h.request('/notifications')
    assert.equal(firstPoll.body.items.length, 1)
    assert.equal(firstPoll.body.items[0].type, 'mention')
    assert.match(firstPoll.body.items[0].title, /mentioned you/)
    assert.equal(firstPoll.body.unread, 1)

    await h.request(`/notifications/${firstPoll.body.items[0].id}/read`, { method: 'POST' })
    assert.equal((await h.request('/notifications')).body.unread, 0)

    await h.request('/notifications/read-all', { method: 'POST' })

    // A mention of somebody outside this workspace notifies nobody.
    h.actAs(owner)
    const outsider = await h.request('/activities', { method: 'POST', json: { kind: 'note', body: '@[Ghost](user-ghost) hello', dealId: deal.id } })
    assert.equal(outsider.body.mentioned, 0)
  })

  test('a failed notification write never fails the saved activity', async () => {
    // The activity is written before mentions are fanned out; a broken
    // notifications table must not turn that save into a 500.
    h.db.sqlite.exec(`CREATE TRIGGER notifications_offline BEFORE INSERT ON notifications BEGIN SELECT RAISE(ABORT, 'notifications offline'); END`)
    let posted
    try {
      posted = await h.request('/activities', {
        method: 'POST',
        json: { kind: 'note', body: 'Hey @[Mia Member](user-mention), heads up', contactId: contact.id },
      })
    } finally {
      h.db.sqlite.exec('DROP TRIGGER notifications_offline')
    }
    assert.equal(posted.status, 201, 'the activity survives a broken notification write')
    assert.equal(posted.body.mentioned, 0, 'and reports no mentions, since none were delivered')

    const timeline = await h.request(`/activities?contactId=${contact.id}`)
    assert.ok(timeline.body.items.some((item) => item.id === posted.body.activity.id), 'the activity is still there')
  })

  test('a provider failure refunds the email it claimed', async () => {
    const spent = () =>
      h.one(`SELECT count FROM usage_counters WHERE workspace_id = ? AND period = ? AND metric = 'emails'`, workspaceId, new Date().toISOString().slice(0, 10))
        ?.count ?? 0
    const before = spent()
    const realFetch = globalThis.fetch
    h.env.BREVO_API_KEY = 'test-key'
    try {
      globalThis.fetch = async () => new Response('nope', { status: 502 })
      const failed = await h.request(`/email-templates/${template.id}/send`, { method: 'POST', json: { contactId: contact.id } })
      assert.equal(failed.status, 200)
      assert.equal(failed.body.sent, false)
      assert.equal(spent(), before, 'a provider error costs no quota')

      // The refund is real: the next delivered email still has its own unit.
      globalThis.fetch = async () => new Response(JSON.stringify({ messageId: 'msg-1' }), { status: 201 })
      const delivered = await h.request(`/email-templates/${template.id}/send`, { method: 'POST', json: { contactId: contact.id } })
      assert.equal(delivered.status, 200)
      assert.equal(delivered.body.sent, true)
      assert.equal(spent(), before + 1, 'a delivered email keeps its unit')
    } finally {
      globalThis.fetch = realFetch
      delete h.env.BREVO_API_KEY
    }
  })

  test('a cadence email that fails at the provider gives its daily unit back', async () => {
    // The cron has its own sender, so it needs its own proof: a provider outage
    // during a cadence step must not spend one of the workspace's 100 emails.
    const spent = () =>
      h.one(`SELECT count FROM usage_counters WHERE workspace_id = ? AND period = ? AND metric = 'emails'`, workspaceId, new Date().toISOString().slice(0, 10))
        ?.count ?? 0
    const sequence = (
      await h.request('/sequences', { method: 'POST', json: { name: 'Provider outage', steps: [{ delayDays: 0, templateId: template.id }] } })
    ).body.sequence
    const enrolled = await h.request(`/sequences/${sequence.id}/enroll`, { method: 'POST', json: { contactIds: [contact.id] } })
    assert.equal(enrolled.status, 201)
    assert.equal(enrolled.body.enrolled, 1)

    const before = spent()
    const realFetch = globalThis.fetch
    h.env.BREVO_API_KEY = 'test-key'
    try {
      globalThis.fetch = async () => new Response('nope', { status: 502 })
      await h.cron(SEQUENCES_CRON)
    } finally {
      globalThis.fetch = realFetch
      delete h.env.BREVO_API_KEY
    }

    const enrollment = h.one(
      `SELECT current_step, status FROM sequence_enrollments WHERE workspace_id = ? AND sequence_id = ? AND contact_id = ?`,
      workspaceId,
      sequence.id,
      contact.id,
    )
    assert.equal(enrollment.current_step, 1, 'the email step ran and claimed its unit')
    assert.equal(enrollment.status, 'completed')
    assert.equal(spent(), before, 'the cron sender gives the claimed unit back')
  })

  test('the other workspace sees none of this', async () => {
    h.actAs(other)
    assert.deepEqual((await h.request('/email-templates')).body.items, [])
    assert.deepEqual((await h.request('/sequences')).body.items, [])
    assert.deepEqual((await h.request('/sequences/enrollments')).body.items, [])
    assert.deepEqual((await h.request('/notifications')).body.items, [])

    const foreignPreview = await h.request(`/email-templates/${template.id}/preview`, { method: 'POST', json: { contactId: contact.id } })
    assert.equal(foreignPreview.status, 404)
    const foreignEnroll = await h.request(`/sequences/${template.id}/enroll`, { method: 'POST', json: { contactIds: [contact.id] } })
    assert.equal(foreignEnroll.status, 404)
    h.actAs(owner)
  })

  test('an unknown cron pattern is ignored, not guessed', async () => {
    const before = h.db.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n
    await h.cron('1 2 3 4 5')

    assert.equal(h.db.sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, before, 'nothing was written')
  })
})
