// AI drafting is optional: the endpoint reports its own absence, the daily cap is
// hard, and the prompt only ever contains the caller's record.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { createHarness } from './support/worker.mjs'
import { userFixture } from './support.mjs'

const day = new Date().toISOString().slice(0, 10)

describe('ai drafting', async () => {
  const h = await createHarness()
  const owner = h.caller()

  const deal = (await h.request('/deals', { method: 'POST', json: { title: 'Alpha renewal', value: 5000, nextStep: 'Send the proposal' } })).body.deal
  const company = (await h.request('/companies', { method: 'POST', json: { name: 'Alpha Industries', industry: 'Widgets' } })).body.company
  const workspaceId = (await h.me()).workspace.id

  test('without the binding the API says so and /me hides the button', async () => {
    assert.equal((await h.me()).ai.available, false)

    const response = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(response.status, 503)
    assert.equal(response.body.error, 'ai_unavailable')
    assert.equal(h.one('SELECT COUNT(*) AS n FROM ai_usage').n, 0, 'a missing binding costs nothing')
  })

  test('with a binding it drafts from this workspace only', async () => {
    const calls = []
    h.env.AI = {
      run: async (model, input) => {
        calls.push({ model, input })
        return { response: 'Hi there, following up on the renewal.' }
      },
    }
    assert.equal((await h.me()).ai.available, true)

    // A second tenant, with a title that must never reach this prompt.
    const other = userFixture()
    h.actAs(other)
    await h.request('/deals', { method: 'POST', json: { title: 'Other tenant secret beta' } })
    h.actAs(owner)

    const response = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(response.status, 200)
    assert.equal(response.body.text, 'Hi there, following up on the renewal.')
    assert.equal(response.body.remaining, 49)

    assert.equal(calls.length, 1)
    // Pinned to a model that is still in the catalog: the previous id
    // (@cf/meta/llama-3.1-8b-instruct) was retired and answered 410/5028.
    assert.equal(calls[0].model, '@cf/google/gemma-4-26b-a4b-it')
    const prompt = calls[0].input.messages.map((message) => message.content).join('\n')
    assert.match(prompt, /Alpha renewal/)
    assert.match(prompt, /Send the proposal/)
    assert.ok(!prompt.includes('Other tenant secret beta'), 'no other workspace data')
    assert.ok(!prompt.includes('@'), 'no email addresses')
  })

  test('the account summary and next-step drafts work too', async () => {
    const summary = await h.request('/ai/draft', { method: 'POST', json: { type: 'summary', recordType: 'company', recordId: company.id } })
    assert.equal(summary.status, 200)

    const nextStep = await h.request('/ai/draft', { method: 'POST', json: { type: 'next_step', recordType: 'deal', recordId: deal.id } })
    assert.equal(nextStep.status, 200)
    assert.equal(nextStep.body.remaining, 47)
  })

  test('a reply in the OpenAI shape is accepted too', async () => {
    h.env.AI = {
      run: async () => ({ choices: [{ message: { role: 'assistant', content: '  Quick check-in on the renewal.  ' } }] }),
    }
    const response = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(response.status, 200)
    assert.equal(response.body.text, 'Quick check-in on the renewal.', 'the newer reply shape is trimmed, not dropped')
  })

    const spentToday = () => h.one('SELECT COALESCE(MAX(count), 0) AS n FROM ai_usage WHERE workspace_id = ? AND day = ?', workspaceId, day).n

  test('a failing model answers 503 instead of inventing a draft', async () => {
    h.env.AI = { run: async () => { throw new Error('410 5028: model deprecated') } }

    const response = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(response.status, 503)
    assert.equal(response.body.error, 'ai_unavailable')
    assert.equal(response.body.text, undefined)
  })

  test('a provider error refunds the call it claimed', async () => {
    const before = spentToday()
    h.env.AI = { run: async () => { throw new Error('3040: out of capacity') } }

    const failed = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(failed.status, 503)
    assert.equal(spentToday(), before, 'a provider error costs no quota')

    // The refund is real, not just an unspent counter: the next draft reports the
    // allowance it would have had without the failure.
    h.env.AI = { run: async () => ({ response: 'Back on track.' }) }
    const recovered = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(recovered.status, 200)
    assert.equal(recovered.body.remaining, 50 - before - 1)
    assert.equal(spentToday(), before + 1)
  })

  test('bad input and unknown records are refused before a call is spent', async () => {
    const before = h.one(`SELECT count FROM ai_usage WHERE workspace_id = ? AND day = ?`, workspaceId, day).count

    const badType = await h.request('/ai/draft', { method: 'POST', json: { type: 'poem', recordType: 'deal', recordId: deal.id } })
    assert.equal(badType.status, 400)
    const badRecord = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: 'deal-nope' } })
    assert.equal(badRecord.status, 404)
    const otherRecordType = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'contact', recordId: deal.id } })
    assert.equal(otherRecordType.status, 400)

    const after = h.one(`SELECT count FROM ai_usage WHERE workspace_id = ? AND day = ?`, workspaceId, day).count
    assert.equal(after, before, 'refused requests do not spend the allowance')
  })

  test('the daily cap is hard', async () => {
    h.db.sqlite
      .prepare(
        `INSERT INTO ai_usage (workspace_id, day, count) VALUES (?, ?, 50)
         ON CONFLICT(workspace_id, day) DO UPDATE SET count = 50`,
      )
      .run(workspaceId, day)

    const response = await h.request('/ai/draft', { method: 'POST', json: { type: 'followup', recordType: 'deal', recordId: deal.id } })
    assert.equal(response.status, 429)
    assert.equal(response.body.error, 'plan_limit')
    assert.equal(response.body.limit, 50)
    assert.equal(typeof response.body.resetsAt, 'number')
    assert.equal(h.one('SELECT count FROM ai_usage WHERE workspace_id = ? AND day = ?', workspaceId, day).count, 50, 'the cap is not exceeded')
  })
})
