import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createDeal, mark } from './support.mjs'

after(cleanup)

const stageOrder = async (stage = 'lead') => {
  const slice = await api(`/deals?stage=${stage}&limit=100`)
  assert.equal(slice.status, 200)
  return slice.body.items
}

const versionOf = async (id) => {
  const detail = await api(`/deals/${id}`)
  assert.equal(detail.status, 200)
  return detail.body.deal.version
}

test('new deals land at the top and the server decides the position', async () => {
  const prefix = mark('Order')
  const a = await createDeal({ title: `${prefix} A` })
  const b = await createDeal({ title: `${prefix} B` })
  const slice = await stageOrder()
  const ids = slice.map((deal) => deal.id)
  assert.ok(ids.indexOf(b) < ids.indexOf(a), 'the newest card is above the older one')
})

test('a move with the current version is accepted and reflected in the order', async () => {
  const a = await createDeal({ title: mark('Move A') })
  const b = await createDeal({ title: mark('Move B') })
  const version = await versionOf(a)

  const moved = await api(`/deals/${a}`, {
    method: 'PATCH',
    json: { stage: 'lead', afterId: b, beforeId: null, version },
  })
  assert.equal(moved.status, 200)

  const slice = await stageOrder()
  const ids = slice.map((deal) => deal.id)
  assert.ok(ids.indexOf(a) > ids.indexOf(b), 'the moved card now sits below its neighbour')
})

test('a stale version is rejected with 409 and writes nothing', async () => {
  const dealId = await createDeal({ title: mark('Stale') })
  assert.equal(await versionOf(dealId), 0, 'a new deal starts at version 0')

  // A successful edit bumps the version, so the client's copy is now stale.
  const edited = await api(`/deals/${dealId}`, { method: 'PATCH', json: { title: mark('Bumped') } })
  assert.equal(edited.status, 200)
  assert.equal(await versionOf(dealId), 1)

  const stale = await api(`/deals/${dealId}`, { method: 'PATCH', json: { stage: 'qualified', version: 0 } })
  assert.equal(stale.status, 409)
  assert.equal(stale.body.error, 'stale_write')
  assert.ok(stale.body.deal, 'the current row is returned so the client can refresh')
  assert.equal(await versionOf(dealId), 1, 'nothing was written')
})

test('an unknown neighbour is rejected', async () => {
  const dealId = await createDeal({ title: mark('Neighbour') })
  const version = await versionOf(dealId)
  const result = await api(`/deals/${dealId}`, {
    method: 'PATCH',
    json: { stage: 'lead', afterId: 'does-not-exist', beforeId: null, version },
  })
  assert.equal(result.status, 409)
  assert.equal(result.body.error, 'invalid_neighbour')
})

test('moving a deal across stages keeps the target stage consistent', async () => {
  const dealId = await createDeal({ title: mark('Cross') })
  const version = await versionOf(dealId)
  const moved = await api(`/deals/${dealId}`, { method: 'PATCH', json: { stage: 'proposal', afterId: null, beforeId: null, version } })
  assert.equal(moved.status, 200)
  assert.equal(moved.body.deal.stage, 'proposal')

  const proposal = await stageOrder('proposal')
  assert.ok(proposal.some((deal) => deal.id === dealId))
  const lead = await stageOrder('lead')
  assert.equal(lead.some((deal) => deal.id === dealId), false)
})

test('two simultaneous moves on the same version: exactly one wins', async () => {
  const a = await createDeal({ title: mark('Race A') })
  const b = await createDeal({ title: mark('Race B') })
  const c = await createDeal({ title: mark('Race C') })
  const version = await versionOf(a)

  const [first, second] = await Promise.all([
    api(`/deals/${a}`, { method: 'PATCH', json: { stage: 'lead', afterId: b, beforeId: null, version } }),
    api(`/deals/${a}`, { method: 'PATCH', json: { stage: 'lead', afterId: c, beforeId: null, version } }),
  ])
  const statuses = [first.status, second.status].sort((x, y) => x - y)
  assert.deepEqual(statuses, [200, 409], `expected one write and one conflict, got ${statuses.join(',')}`)
})

test('repeated moves into the same gap keep a usable ordering key', async () => {
  const left = await createDeal({ title: mark('Gap L') })
  const right = await createDeal({ title: mark('Gap R') })
  // right sits directly below left; insert between them repeatedly.
  for (let i = 0; i < 6; i++) {
    const card = await createDeal({ title: mark(`Gap ${i}`) })
    const version = await versionOf(card)
    const moved = await api(`/deals/${card}`, {
      method: 'PATCH',
      json: { stage: 'lead', afterId: left, beforeId: right, version },
    })
    assert.equal(moved.status, 200)
  }

  const slice = await stageOrder()
  const positions = slice.map((deal) => deal.position)
  assert.deepEqual(positions, [...positions].sort((x, y) => x - y), 'the slice stays ordered')
  const unique = new Set(positions)
  assert.equal(unique.size, positions.length, 'no two cards share a position')
})
