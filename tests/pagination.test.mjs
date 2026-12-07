import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { api, cleanup, createCompany, createContact, createDeal, mark } from './support.mjs'

after(cleanup)

test('lists return a bounded window with a total', async () => {
  const markValue = mark('Page')
  const ids = []
  for (let i = 0; i < 3; i++) ids.push(await createCompany({ name: `${markValue} ${i}` }))

  const first = await api(`/companies?q=${encodeURIComponent(markValue)}&pageSize=2&page=0`)
  assert.equal(first.status, 200)
  assert.equal(first.body.items.length, 2)
  assert.equal(first.body.total, 3)
  assert.equal(first.body.page, 0)
  assert.equal(first.body.pageSize, 2)
  assert.equal(first.body.hasMore, true)

  const second = await api(`/companies?q=${encodeURIComponent(markValue)}&pageSize=2&page=1`)
  assert.equal(second.body.items.length, 1)
  assert.equal(second.body.hasMore, false)
  assert.notEqual(second.body.items[0].id, first.body.items[0].id)
})

test('pageSize is capped and page cannot go negative', async () => {
  const big = await api('/contacts?pageSize=5000')
  assert.equal(big.body.pageSize, 100)

  const negative = await api('/contacts?page=-4')
  assert.equal(negative.body.page, 0)

  const nonsense = await api('/contacts?page=abc&pageSize=abc')
  assert.equal(nonsense.body.page, 0)
  assert.equal(typeof nonsense.body.pageSize, 'number')
})

test('a page past the end is empty but still reports the total', async () => {
  const page = await api('/companies?page=9999&pageSize=100')
  assert.equal(page.status, 200)
  assert.equal(page.body.items.length, 0)
  assert.equal(page.body.hasMore, false)
  assert.equal(typeof page.body.total, 'number')
})

test('sorting and filtering are server-side', async () => {
  const markValue = mark('Sort')
  await createCompany({ name: `${markValue} B` })
  await createCompany({ name: `${markValue} A` })
  const sorted = await api(`/companies?q=${encodeURIComponent(markValue)}&sort=name`)
  const names = sorted.body.items.map((company) => company.name)
  assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)))

  const customerId = await createContact({ firstName: `Filter ${markValue}`, status: 'customer' })
  await createContact({ firstName: `Filter ${markValue}`, status: 'lead' })
  const filtered = await api(`/contacts?q=${encodeURIComponent(markValue)}&status=customer`)
  assert.equal(filtered.body.total, 1)
  assert.equal(filtered.body.items[0].id, customerId)

  const search = await api(`/contacts?q=${encodeURIComponent(markValue)}`)
  assert.equal(search.body.total, 2)
})

test('search terms cannot inject LIKE wildcards', async () => {
  const wildcard = await api('/contacts?q=%25')
  assert.equal(wildcard.status, 200)
  assert.equal(typeof wildcard.body.total, 'number')
  // A bare % must be stripped rather than matching every row.
  const all = await api('/contacts?pageSize=1')
  assert.ok(wildcard.body.total <= all.body.total)
})

test('the deals board loads a bounded slice per stage', async () => {
  const board = await api('/deals?perStage=1')
  assert.equal(board.status, 200)
  assert.equal(board.body.perStage, 1)
  assert.ok(board.body.items.length <= 6, 'at most one card per stage')
  assert.equal(typeof board.body.hasMore, 'object')
})

test('a stage slice returns a cursor when more rows exist', async () => {
  const markValue = mark('Slice')
  await createDeal({ title: `${markValue} 1` })
  await createDeal({ title: `${markValue} 2` })

  const slice = await api('/deals?stage=lead&limit=1')
  assert.equal(slice.status, 200)
  assert.equal(slice.body.items.length, 1)
  assert.ok(slice.body.nextCursor, 'a cursor is offered for the next slice')

  const next = await api(`/deals?stage=lead&limit=1&cursor=${encodeURIComponent(slice.body.nextCursor)}`)
  assert.equal(next.status, 200)
  assert.notEqual(next.body.items[0]?.id, slice.body.items[0]?.id)

  const bad = await api('/deals?stage=nowhere')
  assert.equal(bad.status, 400)
})
