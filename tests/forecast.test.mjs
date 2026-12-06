// Forecasting and goals: the numbers must reconcile with the deal list, and a
// goal's actual must be the same won-deal arithmetic the dashboard shows.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const DAY = 86_400_000
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10)
const monthStart = `${new Date().toISOString().slice(0, 7)}-01`
const closeInMonth = `${new Date().toISOString().slice(0, 7)}-28`

describe('forecast and goals', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  const proposal = (
    await h.request('/deals', { method: 'POST', json: { title: 'Forecast proposal', value: 20000, stage: 'proposal', closeDate: closeInMonth } })
  ).body.deal
  await h.request('/deals', { method: 'POST', json: { title: 'Forecast lead', value: 5000, stage: 'lead', closeDate: isoDay(3) } })
  const won = (await h.request('/deals', { method: 'POST', json: { title: 'Forecast won', value: 9000, stage: 'won', closeDate: isoDay(-1) } })).body.deal
  await h.request('/deals', { method: 'POST', json: { title: 'Forecast lost', value: 7000, stage: 'lost', closeDate: isoDay(-1) } })

  const pipelines = (await h.request('/pipelines')).body.items
  const defaultPipeline = pipelines.find((pipeline) => pipeline.isDefault)
  const probability = new Map(defaultPipeline.stages.map((stage) => [stage.key, stage.probability]))

  test('the weighted forecast reconciles with the deal list', async () => {
    const forecast = (await h.request('/forecast?period=month')).body
    const list = (await h.request('/deals?view=list&pageSize=100')).body.items

    // The API counts open deals expected in the window (or with no close date).
    const open = list.filter(
      (deal) => deal.stage !== 'won' && deal.stage !== 'lost' && (deal.closeDate === null || (deal.closeDate >= forecast.start && deal.closeDate < forecast.end)),
    )
    const expectedWeighted = open.reduce((sum, deal) => sum + (deal.value * (probability.get(deal.stage) ?? 0)) / 100, 0)
    const expectedBest = open.reduce((sum, deal) => sum + deal.value, 0)

    assert.equal(forecast.period, 'month')
    assert.ok(forecast.weighted > 0, 'open deals contribute weight')
    assert.equal(forecast.bestCase, Math.round(expectedBest))
    assert.ok(Math.abs(forecast.weighted - Math.round(expectedWeighted)) <= 2, 'weighted matches value × stage probability')
    assert.ok(forecast.weighted <= forecast.bestCase)
    assert.equal(forecast.openCount, open.length)

    assert.equal(forecast.byPipeline.reduce((sum, bucket) => sum + bucket.weighted, 0), forecast.weighted)
    assert.equal(forecast.byOwner.reduce((sum, bucket) => sum + bucket.bestCase, 0), forecast.bestCase)
    assert.ok(forecast.byPipeline.some((bucket) => bucket.id === proposal.pipelineId))
  })

  test('committed is the won value inside the period', async () => {
    const forecast = (await h.request('/forecast?period=month')).body
    const list = (await h.request('/deals?view=list&pageSize=100')).body.items
    const expected = list
      .filter((deal) => deal.stage === 'won' && deal.closeDate && deal.closeDate >= monthStart)
      .reduce((sum, deal) => sum + deal.value, 0)

    assert.equal(forecast.committed, expected)
    assert.ok(forecast.committed >= won.value, 'the deal we just won is included')

    const quarter = (await h.request('/forecast?period=quarter')).body
    assert.equal(quarter.period, 'quarter')
    assert.ok(quarter.start < quarter.end)
  })

  test('goals carry their actual and retarget instead of duplicating', async () => {
    const created = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: 50000 } })
    assert.equal(created.status, 201)
    assert.equal(created.body.goal.target, 50000)

    const forecast = (await h.request('/forecast?period=month')).body
    assert.equal(created.body.goal.actual, forecast.committed, 'actual is the committed revenue')

    const again = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: 75000 } })
    assert.equal(again.status, 201)
    assert.equal(again.body.goal.target, 75000)

    const list = (await h.request('/goals?period=month')).body.items
    assert.equal(list.length, 1, 'one goal per period and metric')
    assert.equal(list[0].target, 75000)

    const countGoal = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'deals_won', target: 4 } })
    assert.equal(countGoal.status, 201)
    assert.equal(countGoal.body.goal.actual, forecast.wonCount)

    const patched = await h.request(`/goals/${countGoal.body.goal.id}`, { method: 'PATCH', json: { target: 6 } })
    assert.equal(patched.status, 200)
    assert.equal(patched.body.goal.target, 6)

    const removed = await h.request(`/goals/${list[0].id}`, { method: 'DELETE' })
    assert.equal(removed.status, 200)
    assert.equal((await h.request('/goals?period=month')).body.items.length, 1)
  })

  test('goals are settings-level and tenant-scoped', async () => {
    h.setRole('member')
    const denied = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: 10 } })
    assert.equal(denied.status, 403)
    h.setRole('owner')

    const invalid = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: -1 } })
    assert.equal(invalid.status, 400)

    const stranger = await h.request('/goals', { method: 'POST', json: { period: 'month', metric: 'revenue', target: 10, userId: 'user-nobody' } })
    assert.equal(stranger.status, 400, 'a goal can only name an active member')

    h.actAs(other)
    assert.deepEqual((await h.request('/goals?period=month')).body.items, [])
    h.actAs(owner)
    assert.equal((await h.request('/goals?period=month')).body.items.length, 1, 'the owner still sees their own goal')
  })
})
