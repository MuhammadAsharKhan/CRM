// Pipelines: stages own their probability, deals stay inside one pipeline, and
// the weighted forecast reads those probabilities.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

describe('pipelines', async () => {
  const h = await createHarness()
  const owner = h.caller()
  const other = userFixture()

  test('a workspace starts with a default pipeline of six stages', async () => {
    const list = await h.request('/pipelines')
    assert.equal(list.status, 200)
    assert.equal(list.body.items.length, 1)
    const [pipeline] = list.body.items
    assert.equal(pipeline.isDefault, true)
    assert.deepEqual(
      pipeline.stages.map((stage) => stage.key),
      ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'],
    )
    assert.equal(pipeline.stages.find((stage) => stage.key === 'won').probability, 100)
  })

  test('a second pipeline has its own stages', async () => {
    const created = await h.request('/pipelines', {
      method: 'POST',
      json: {
        name: 'Enterprise',
        stages: [
          { label: 'Discovery', probability: 20 },
          { label: 'Pilot', probability: 60 },
          { label: 'Signed', probability: 100 },
        ],
      },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.pipeline.name, 'Enterprise')
    assert.equal(created.body.pipeline.isDefault, false)
    assert.deepEqual(
      created.body.pipeline.stages.map((stage) => stage.key),
      ['discovery', 'pilot', 'signed'],
    )
  })

  test('deals are isolated per pipeline', async () => {
    const pipelines = (await h.request('/pipelines')).body.items
    const enterprise = pipelines.find((pipeline) => pipeline.name === 'Enterprise')
    const pipelineId = enterprise.id

    const created = await h.request('/deals', {
      method: 'POST',
      json: { title: 'Pilot deal', value: 10000, pipelineId, stage: 'pilot' },
    })
    assert.equal(created.status, 201)
    assert.equal(created.body.deal.pipelineId, pipelineId)
    assert.equal(created.body.deal.stage, 'pilot')

    const inEnterprise = await h.request(`/deals?view=list&pipelineId=${pipelineId}`)
    assert.ok(inEnterprise.body.items.some((deal) => deal.id === created.body.deal.id))

    const defaultBoard = await h.request('/deals')
    assert.ok(!defaultBoard.body.items.some((deal) => deal.id === created.body.deal.id))

    const wrongStage = await h.request('/deals', { method: 'POST', json: { title: 'Bad stage', pipelineId, stage: 'lead' } })
    assert.equal(wrongStage.status, 400)
  })

  test('stage probability drives the weighted value', async () => {
    const pipelines = (await h.request('/pipelines')).body.items
    const enterprise = pipelines.find((pipeline) => pipeline.name === 'Enterprise')
    const after = (await h.request('/pipelines')).body.items.find((pipeline) => pipeline.id === enterprise.id)

    // 10,000 at 60% plus nothing else open.
    assert.equal(after.forecast.openCount, 1)
    assert.equal(after.forecast.openValue, 10000)
    assert.equal(after.forecast.weightedValue, 6000)

    const stages = after.stages.map((stage) => (stage.key === 'pilot' ? { ...stage, probability: 30 } : stage))
    const saved = await h.request(`/pipelines/${enterprise.id}/stages`, { method: 'PUT', json: { stages } })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.pipeline.forecast.weightedValue, 3000)
  })

  test('a stage that still holds deals cannot be removed', async () => {
    const enterprise = (await h.request('/pipelines')).body.items.find((pipeline) => pipeline.name === 'Enterprise')
    const stages = enterprise.stages.filter((stage) => stage.key !== 'pilot')
    const attempt = await h.request(`/pipelines/${enterprise.id}/stages`, { method: 'PUT', json: { stages } })
    assert.equal(attempt.status, 409)
    assert.equal(attempt.body.error, 'stage_in_use')
  })

  test('the default pipeline cannot be deleted and a used one is refused', async () => {
    const pipelines = (await h.request('/pipelines')).body.items
    const fallback = pipelines.find((pipeline) => pipeline.isDefault)
    const deniedDefault = await h.request(`/pipelines/${fallback.id}`, { method: 'DELETE' })
    assert.equal(deniedDefault.status, 409)
    assert.equal(deniedDefault.body.error, 'pipeline_default')

    const used = pipelines.find((pipeline) => pipeline.name === 'Enterprise')
    const deniedUsed = await h.request(`/pipelines/${used.id}`, { method: 'DELETE' })
    assert.equal(deniedUsed.status, 409)
    assert.equal(deniedUsed.body.error, 'pipeline_in_use')

    const empty = await h.request('/pipelines', { method: 'POST', json: { name: 'Scratch' } })
    const removed = await h.request(`/pipelines/${empty.body.pipeline.id}`, { method: 'DELETE' })
    assert.equal(removed.status, 200)
  })

  test('another workspace sees neither the pipeline nor its deals', async () => {
    h.actAs(other)
    const list = await h.request('/pipelines')
    assert.equal(list.body.items.length, 1)
    const mine = list.body.items[0]

    h.actAs(owner)
    const foreignId = (await h.request('/pipelines')).body.items.find((pipeline) => pipeline.name === 'Enterprise').id
    const foreignStages = (await h.request(`/deals?pipelineId=${foreignId}`)).body.stages

    h.actAs(other)
    const attempt = await h.request('/deals', { method: 'POST', json: { title: 'Cross', pipelineId: foreignId, stage: 'pilot' } })
    assert.equal(attempt.status, 400)
    assert.equal(attempt.body.error, 'validation_error')

    const board = await h.request(`/deals?pipelineId=${foreignId}`)
    assert.equal(board.body.pipelineId, mine.id, 'an unknown pipeline falls back to the caller’s own')
    assert.ok(!board.body.stages.some((stage) => foreignStages.some((foreign) => foreign.key === stage.key && foreign.id === stage.id)))
  })

  test('only owners and admins may change pipelines', async () => {
    h.setRole('viewer')
    const denied = await h.request('/pipelines', { method: 'POST', json: { name: 'Nope' } })
    assert.equal(denied.status, 403)
    h.setRole('owner')
  })
})
