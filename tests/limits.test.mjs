// Free-plan limits are enforced by the server, not the UI: the cap responses,
// the counters behind them and the deployment-wide kill switch all live here.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const today = new Date().toISOString().slice(0, 10)

describe('free-plan limits', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const workspaceId = (await h.me()).workspace.id

  function recordCount() {
    return h.one(
      `SELECT (SELECT COUNT(*) FROM contacts WHERE workspace_id = ?)
            + (SELECT COUNT(*) FROM companies WHERE workspace_id = ?)
            + (SELECT COUNT(*) FROM deals WHERE workspace_id = ?) AS n`,
      workspaceId,
      workspaceId,
      workspaceId,
    ).n
  }

  test('the 10,001st record is refused with plan_limit', async () => {
    const pipeline = h.one(`SELECT id FROM pipelines WHERE workspace_id = ? ORDER BY is_default DESC LIMIT 1`, workspaceId)
    const missing = 10_000 - recordCount()
    assert.ok(missing > 0, 'the fixture workspace starts below the cap')
    h.db.sqlite.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${missing})
       INSERT INTO deals (id, workspace_id, pipeline_id, title, value, stage, position, created_at, updated_at)
       SELECT 'bulk-' || i, '${workspaceId}', '${pipeline.id}', 'Bulk deal ' || i, 0, 'lead', 0, 1, 1 FROM n`,
    )
    assert.equal(recordCount(), 10_000)

    const refused = await h.request('/contacts', { method: 'POST', json: { firstName: 'Over', lastName: 'Cap' } })
    assert.equal(refused.status, 402)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'records')
    assert.equal(refused.body.limit, 10_000)
    assert.equal(refused.body.used, 10_000)
    assert.equal(typeof refused.body.resetsAt, 'number')

    // Nothing was written, and deletes frees a slot again.
    assert.equal(recordCount(), 10_000)
    h.db.sqlite.prepare(`DELETE FROM deals WHERE id LIKE 'bulk-%' AND workspace_id = ?`).run(workspaceId)
    const saved = await h.request('/contacts', { method: 'POST', json: { firstName: 'Under', lastName: 'Cap' } })
    assert.equal(saved.status, 201)
  })

  test('the 6th member is refused, and the invitation stays pending', async () => {
    // The workspace starts with its owner; fill the other four seats.
    for (let index = 0; index < 4; index++) {
      const sub = `seat-${index}`
      const t = Date.now()
      h.db.sqlite
        .prepare(`INSERT INTO users (id, email, name, picture, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)`)
        .run(sub, `${sub}@example.test`, `Seat ${index}`, t, t)
      h.db.sqlite
        .prepare(`INSERT INTO memberships (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'member', 'active', ?, ?)`)
        .run(workspaceId, sub, t, t)
    }
    const members = h.one(`SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND status = 'active'`, workspaceId).n
    assert.equal(members, 5)

    const invited = await h.request('/invitations', { method: 'POST', json: { email: 'sixth@example.test', role: 'member' } })
    assert.equal(invited.status, 201)

    h.actAs(userFixture({ uid: 'user-sixth', email: 'sixth@example.test', name: 'Sixth Member' }))
    const refused = await h.request(`/invitations/${invited.body.token}/accept`, { method: 'POST' })
    assert.equal(refused.status, 402)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'members')
    assert.equal(refused.body.limit, 5)
    assert.equal(refused.body.used, 5)

    const invitation = h.one(`SELECT status FROM invitations WHERE email = 'sixth@example.test'`)
    assert.equal(invitation.status, 'pending', 'a refused accept can be retried once a seat frees up')
    assert.equal(h.one(`SELECT COUNT(*) AS n FROM memberships WHERE workspace_id = ? AND user_id = 'user-sixth'`, workspaceId).n, 0)
    h.actAs(owner)
  })

  test('the 6th webhook is refused', async () => {
    for (let index = 0; index < 5; index++) {
      const created = await h.request('/webhooks', { method: 'POST', json: { url: `https://hooks.example.test/${index}`, events: ['deal.created'] } })
      assert.equal(created.status, 201, `webhook ${index + 1} is allowed`)
    }
    const refused = await h.request('/webhooks', { method: 'POST', json: { url: 'https://hooks.example.test/6', events: ['deal.created'] } })
    assert.equal(refused.status, 402)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'webhooks')
    assert.equal(refused.body.limit, 5)
  })

  test('an import of more than 2,000 rows is refused', async () => {
    const header = 'First name,Last name,Email\n'
    const rows = Array.from({ length: 2_001 }, (_, index) => `Row${index},Cap,row${index}@example.test\n`).join('')
    const form = new FormData()
    form.set('file', new File([header + rows], 'too-many.csv', { type: 'text/csv' }))
    form.set('commit', '1')
    const refused = await h.request('/import/contacts', { method: 'POST', body: form })
    assert.equal(refused.status, 402)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'import_rows')
    assert.equal(refused.body.limit, 2_000)
    assert.equal(refused.body.used, 2_001)
  })

  test('the AI cap answers plan_limit once the 50 drafts are spent', async () => {
    h.env.AI = { run: async () => ({ response: 'A draft.' }) }
    const deal = (await h.request('/deals', { method: 'POST', json: { title: 'AI cap deal' } })).body.deal
    h.db.sqlite
      .prepare(`INSERT INTO ai_usage (workspace_id, day, count) VALUES (?, ?, 50) ON CONFLICT(workspace_id, day) DO UPDATE SET count = 50`)
      .run(workspaceId, today)

    const refused = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(refused.status, 429)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'ai_calls')
    assert.equal(refused.body.limit, 50)
    assert.equal(refused.body.used, 50)
    assert.equal(typeof refused.body.resetsAt, 'number')
  })

  test('the degraded flag pauses AI but leaves cheap reads up', async () => {
    // The deployment has used 90k of its 100k free requests today.
    h.db.sqlite
      .prepare(
        `INSERT INTO usage_counters (workspace_id, period, metric, count) VALUES (?, ?, 'requests', 90000)
         ON CONFLICT(workspace_id, period, metric) DO UPDATE SET count = 90000`,
      )
      .run(workspaceId, today)

    const deal = (await h.request('/deals', { method: 'POST', json: { title: 'Degraded deal' } })).body.deal
    const refused = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(refused.status, 503)
    assert.equal(refused.body.error, 'service_busy')
    assert.equal(typeof refused.body.resetsAt, 'number')
    assert.ok(Number(refused.headers.get('retry-after')) > 0, 'the client is told when to come back')

    // A page load still works, and the usage endpoint reports the state.
    const list = await h.request('/contacts')
    assert.equal(list.status, 200)
    const usage = await h.request('/usage')
    assert.equal(usage.status, 200)
    assert.equal(usage.body.degraded, true)
  })

  test('the usage endpoint measures this workspace and its limits', async () => {
    const usage = (await h.request('/usage')).body
    assert.equal(usage.records.limit, 10_000)
    assert.equal(usage.members.limit, 5)
    assert.equal(usage.storage.limit, 500 * 1024 * 1024)
    assert.equal(usage.storage.unit, 'bytes')
    assert.equal(usage.aiCalls.limit, 50)
    assert.equal(usage.emails.limit, 100)
    assert.equal(usage.aiCalls.used, 50)
    assert.ok(usage.records.used > 0)
    assert.equal(typeof usage.resetsAt, 'number')
    assert.ok(usage.resetsAt > Date.now(), 'the reset is in the future')
  })

  test('the nightly cron prunes counters past the retention window', async () => {
    const day = (offset) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)
    const insert = h.db.sqlite.prepare(`INSERT INTO usage_counters (workspace_id, period, metric, count) VALUES (?, ?, 'requests', 1)`)
    insert.run(workspaceId, day(30))
    insert.run(workspaceId, day(8))
    insert.run(workspaceId, day(6))

    await h.cron('0 3 * * *')

    const periods = h.db.sqlite
      .prepare(`SELECT period FROM usage_counters WHERE workspace_id = ? AND period IN (?, ?, ?) ORDER BY period`)
      .all(workspaceId, day(30), day(8), day(6))
      .map((row) => row.period)
    assert.deepEqual(periods, [day(6)], 'seven days are kept, older days are pruned')
    assert.ok(
      h.one(`SELECT COUNT(*) AS n FROM usage_counters WHERE workspace_id = ? AND period = ?`, workspaceId, today).n > 0,
      'today\'s counters survive',
    )
  })

  test('R2 stops at the free allowance instead of billing for the overage', async () => {
    const month = new Date().toISOString().slice(0, 7)
    const setOps = h.db.sqlite.prepare(
      `INSERT INTO r2_ops (workspace_id, period, metric, count) VALUES (?, ?, ?, ?)
       ON CONFLICT(workspace_id, period, metric) DO UPDATE SET count = excluded.count`,
    )
    const contactId = (await h.request('/contacts', { method: 'POST', json: { firstName: 'R2', lastName: 'Cap' } })).body.contact.id
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

    // Class A: at the monthly cap an upload is refused and nothing is stored.
    setOps.run(workspaceId, month, 'r2_writes', 800_000)
    const refused = await h.upload('/files', { bytes: png, name: 'cap.png', type: 'image/png', fields: { contactId } })
    assert.equal(refused.status, 429)
    assert.equal(refused.body.error, 'plan_limit')
    assert.equal(refused.body.metric, 'r2_writes')
    assert.equal(refused.body.limit, 800_000)
    assert.ok(refused.body.resetsAt > Date.now(), 'the reset is the first of next month')
    assert.ok(Number(refused.headers.get('retry-after')) > 0)
    assert.equal(h.one(`SELECT COUNT(*) AS n FROM files WHERE workspace_id = ?`, workspaceId).n, 0, 'a refused upload writes no row')

    // One under the cap it goes through, and the operation is counted.
    setOps.run(workspaceId, month, 'r2_writes', 799_999)
    const saved = await h.upload('/files', { bytes: png, name: 'fits.png', type: 'image/png', fields: { contactId } })
    assert.equal(saved.status, 201)
    assert.equal(
      h.one(`SELECT count FROM r2_ops WHERE workspace_id = ? AND period = ? AND metric = 'r2_writes'`, workspaceId, month).count,
      800_000,
      'the upload is the operation that fills the cap',
    )

    // Class B: reads have their own, larger allowance.
    setOps.run(workspaceId, month, 'r2_reads', 8_000_000)
    const download = await h.request(`/files/${saved.body.file.id}`)
    assert.equal(download.status, 429)
    assert.equal(download.body.metric, 'r2_reads')

    setOps.run(workspaceId, month, 'r2_reads', 0)
    const allowed = await h.request(`/files/${saved.body.file.id}`)
    assert.equal(allowed.status, 200)
    assert.equal(h.one(`SELECT count FROM r2_ops WHERE workspace_id = ? AND period = ? AND metric = 'r2_reads'`, workspaceId, month).count, 1)

    // The 9 GB free storage ceiling is account-wide: another workspace's bytes
    // count towards it, while this workspace is nowhere near its own 500 MB.
    setOps.run(workspaceId, month, 'r2_writes', 0)
    const t = Date.now()
    h.db.sqlite.prepare(`INSERT INTO workspaces (id, name, created_at) VALUES ('ws-budget', 'Budget', ?)`).run(t)
    h.db.sqlite
      .prepare(
        `INSERT INTO contacts (id, workspace_id, first_name, last_name, status, hue, last_activity_at, created_at, updated_at)
         VALUES ('p-budget', 'ws-budget', 'Bud', 'Get', 'lead', 0, ?, ?, ?)`,
      )
      .run(t, t, t)
    h.db.sqlite.prepare(`UPDATE contacts SET avatar_bytes = ? WHERE id = 'p-budget'`).run(9 * 1024 * 1024 * 1024)

    const full = await h.upload('/files', { bytes: png, name: 'full.png', type: 'image/png', fields: { contactId } })
    assert.equal(full.status, 429)
    assert.equal(full.body.metric, 'r2_storage')
    h.db.sqlite.prepare(`DELETE FROM contacts WHERE id = 'p-budget'`).run()
    h.db.sqlite.prepare(`DELETE FROM workspaces WHERE id = 'ws-budget'`).run()
  })

  test('an upload that fails to save its row leaves no bytes behind', async () => {
    const contactId = (await h.request('/contacts', { method: 'POST', json: { firstName: 'Orphan', lastName: 'Check' } })).body.contact.id
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])

    // The object is stored first, so the record write is the part that can fail.
    const realDb = h.env.DB
    const filesBefore = h.one(`SELECT COUNT(*) AS n FROM files WHERE workspace_id = ?`, workspaceId).n
    const objectsBefore = h.bucket.objects.size
    h.env.DB = new Proxy(realDb, {
      get(target, prop) {
        if (prop === 'batch') return async () => {
          throw new Error('the write failed')
        }
        const value = Reflect.get(target, prop)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    let failed
    try {
      failed = await h.upload('/files', { bytes: png, name: 'orphan.png', type: 'image/png', fields: { contactId } })
    } finally {
      h.env.DB = realDb
    }

    assert.equal(failed.status, 500)
    assert.equal(
      h.one(`SELECT COUNT(*) AS n FROM files WHERE workspace_id = ?`, workspaceId).n,
      filesBefore,
      'no file row was written',
    )
    assert.equal(h.bucket.objects.size, objectsBefore, 'the stored object was removed, so it costs no storage')
  })

  test('a second workspace has its own counters', async () => {
    const other = userFixture()
    h.actAs(other)
    const usage = (await h.request('/usage')).body
    assert.equal(usage.aiCalls.used, 0, 'no AI calls were spent here')
    assert.equal(usage.members.used, 1)
    assert.ok(usage.records.used < 10_000)
    h.actAs(owner)
  })
})
