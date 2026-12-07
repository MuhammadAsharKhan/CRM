// Webhooks: the SSRF guard, the queued delivery and its HMAC signature, and the
// retry schedule. Delivery runs through the cron, with `fetch` stubbed so no test
// ever touches the network.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { afterEach, describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const realFetch = globalThis.fetch
let sent = []

function stubFetch(handler) {
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), init })
    return handler(url, init)
  }
}

afterEach(() => {
  globalThis.fetch = realFetch
  sent = []
})

describe('webhooks', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()
  let hook

  test('private and non-https URLs are refused', async () => {
    for (const url of [
      'http://hooks.example.test/crm',
      'ftp://hooks.example.test/crm',
      'https://localhost/crm',
      'https://api.localhost/crm',
      'https://internal/crm',
      'https://metadata.google.internal/computeMetadata/v1',
      'https://192.168.1.20/crm',
      'https://192.168.0.1/crm',
      'https://10.0.0.5/crm',
      'https://172.16.0.1/crm',
      'https://172.31.255.254/crm',
      'https://169.254.169.254/latest/meta-data',
      'https://0.0.0.0/crm',
      'https://127.0.0.1/crm',
      'https://127.1/crm',
      'https://2130706433/crm',
      'https://0x7f.0.0.1/crm',
      'https://100.64.0.1/crm',
      'https://192.0.0.1/crm',
      'https://198.18.0.1/crm',
      'https://[::1]/crm',
      'https://[fc00::1]/crm',
      'https://user:pass@hooks.example.test/crm',
    ]) {
      const response = await h.request('/webhooks', { method: 'POST', json: { url, events: ['deal.created'] } })
      assert.equal(response.status, 400, `${url} should be refused`)
      assert.ok(response.body.fields.url, 'the field explains why')
    }
  })

  test('creating one returns the signing secret once', async () => {
    const created = await h.request('/webhooks', { method: 'POST', json: { url: 'https://hooks.example.test/crm', events: ['deal.created'] } })
    assert.equal(created.status, 201)
    hook = created.body.webhook
    assert.equal(hook.url, 'https://hooks.example.test/crm')
    assert.deepEqual(hook.events, ['deal.created'])
    assert.match(hook.secret, /^[0-9a-f]{48}$/)

    const list = (await h.request('/webhooks')).body.items
    assert.equal(list.length, 1)
    assert.equal(list[0].secret, undefined, 'the secret is not listed again')
  })

  test('a matching event fires with a verifiable signature', async () => {
    stubFetch(async () => new Response('ok', { status: 200 }))

    const deal = await h.request('/deals', { method: 'POST', json: { title: 'Hook deal', value: 900 } })
    assert.equal(deal.status, 201)

    const queued = h.one(`SELECT * FROM webhook_deliveries WHERE webhook_id = ? AND event = 'deal.created'`, hook.id)
    assert.ok(queued, 'the delivery was queued')
    assert.equal(queued.status, 'pending')

    await h.cron('*/15 * * * *')

    assert.equal(sent.length, 1, 'exactly one delivery went out')
    const [{ url, init }] = sent
    assert.equal(url, 'https://hooks.example.test/crm')
    assert.equal(init.method, 'POST')

    const expected = `sha256=${createHmac('sha256', hook.secret).update(init.body).digest('hex')}`
    assert.equal(init.headers['x-crm-signature'], expected, 'the signature is HMAC-SHA256 of the body')

    const payload = JSON.parse(init.body)
    assert.equal(payload.event, 'deal.created')
    assert.equal(payload.data.title, 'Hook deal')

    const row = h.one(`SELECT * FROM webhook_deliveries WHERE webhook_id = ? AND event = 'deal.created'`, hook.id)
    assert.equal(row.status, 'delivered')
    assert.equal(row.attempts, 1)

    await h.cron('*/15 * * * *')
    assert.equal(sent.length, 1, 'a delivered attempt is never sent again')
  })

  test('a failing endpoint is retried and then given up on', async () => {
    stubFetch(async () => new Response('nope', { status: 500 }))
    sent = []

    await h.request('/deals', { method: 'POST', json: { title: 'Retry deal' } })
    const delivery = h.one(`SELECT * FROM webhook_deliveries ORDER BY created_at DESC LIMIT 1`)
    assert.equal(delivery.status, 'pending')

    for (let attempt = 1; attempt <= 4; attempt++) {
      h.db.sqlite.prepare('UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE id = ?').run(delivery.id)
      await h.cron('*/15 * * * *')
      const row = h.one('SELECT * FROM webhook_deliveries WHERE id = ?', delivery.id)
      assert.equal(row.attempts, attempt)
      if (attempt < 4) {
        assert.equal(row.status, 'pending', 'still due a retry')
        assert.ok(row.next_attempt_at > 0)
        assert.match(row.last_error, /500/)
      } else {
        assert.equal(row.status, 'failed', 'four attempts is the limit')
      }
    }

    h.db.sqlite.prepare('UPDATE webhook_deliveries SET next_attempt_at = 0 WHERE id = ?').run(delivery.id)
    sent = []
    await h.cron('*/15 * * * *')
    assert.equal(sent.length, 0, 'a failed delivery stays failed')
  })

  test('the test button queues a ping that the cron sends', async () => {
    stubFetch(async () => new Response('ok', { status: 200 }))
    const tested = await h.request(`/webhooks/${hook.id}/test`, { method: 'POST' })
    assert.equal(tested.status, 200)
    await h.cron('*/15 * * * *')
    assert.equal(sent.length >= 1, true)
    const ping = sent.find((request) => JSON.parse(request.init.body).event === 'ping')
    assert.ok(ping, 'the ping was delivered')
  })

  test('webhooks belong to one workspace and to owner/admin', async () => {
    h.setRole('member')
    assert.equal((await h.request('/webhooks', { method: 'POST', json: { url: 'https://hooks.example.test/x', events: ['deal.created'] } })).status, 403)
    h.setRole('owner')

    h.actAs(other)
    assert.deepEqual((await h.request('/webhooks')).body.items, [])
    assert.equal((await h.request(`/webhooks/${hook.id}`, { method: 'DELETE' })).status, 200, 'a foreign id deletes nothing')
    h.actAs(owner)
    const still = (await h.request('/webhooks')).body.items
    assert.equal(still.length, 1)
  })
})
