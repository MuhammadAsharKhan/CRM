// The API client's 401 rule, driven directly: the first request carries the
// current token, a 401 refreshes it once and retries, and a second 401 ends the
// session instead of looping.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ApiError, request } from '../src/app/lib/request.ts'

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A scripted transport: each call returns the next queued response. */
function harness({ responses, tokens = ['first-token', 'fresh-token'] }) {
  const calls = []
  const tokenCalls = []
  let ended = 0
  const deps = {
    send: async (path, init, token) => {
      calls.push({ path, init, token })
      const next = responses[calls.length - 1]
      if (!next) throw new Error(`unexpected request ${calls.length}`)
      return typeof next === 'function' ? next() : next
    },
    token: async (forceRefresh = false) => {
      tokenCalls.push(forceRefresh)
      return forceRefresh ? (tokens[1] ?? null) : (tokens[0] ?? null)
    },
    endSession: async () => {
      ended += 1
    },
  }
  return { deps, calls, tokenCalls, ended: () => ended }
}

test('a successful request carries the current token and parses the body', async () => {
  const h = harness({ responses: [json({ id: 'ws-1' })] })
  const body = await request('/me', undefined, h.deps)

  assert.deepEqual(body, { id: 'ws-1' })
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].token, 'first-token')
  assert.deepEqual(h.tokenCalls, [false], 'no forced refresh when nothing failed')
  assert.equal(h.ended(), 0)
})

test('a 401 refreshes the token once, retries, and returns the retry body', async () => {
  const h = harness({ responses: [json({ error: 'unauthenticated' }, 401), json({ id: 'ws-1' })] })
  const body = await request('/me', undefined, h.deps)

  assert.deepEqual(body, { id: 'ws-1' })
  assert.equal(h.calls.length, 2, 'exactly one retry')
  assert.equal(h.calls[0].token, 'first-token')
  assert.equal(h.calls[1].token, 'fresh-token', 'the retry uses the refreshed token')
  assert.deepEqual(h.tokenCalls, [false, true])
  assert.equal(h.ended(), 0, 'a recovered request does not sign the person out')
})

test('the retry repeats the method and body', async () => {
  const h = harness({ responses: [json({ error: 'unauthenticated' }, 401), json({ id: 'c-1' }, 201)] })
  const init = { method: 'POST', json: { firstName: 'Ada' } }
  await request('/contacts', init, h.deps)

  assert.equal(h.calls[1].init, init)
  assert.equal(h.calls[1].init.method, 'POST')
})

test('a second 401 ends the session and throws instead of retrying again', async () => {
  const h = harness({ responses: [json({ error: 'unauthenticated' }, 401), json({ error: 'unauthenticated' }, 401)] })

  await assert.rejects(request('/me', undefined, h.deps), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 401)
    assert.equal(error.code, 'unauthenticated')
    return true
  })
  assert.equal(h.calls.length, 2, 'one retry, never a loop')
  assert.equal(h.ended(), 1)
})

test('a 401 with no refreshed token ends the session without a retry', async () => {
  const h = harness({ responses: [json({ error: 'unauthenticated' }, 401)], tokens: ['stale-token', null] })

  await assert.rejects(request('/me', undefined, h.deps), ApiError)
  assert.equal(h.calls.length, 1, 'nothing to retry with')
  assert.deepEqual(h.tokenCalls, [false, true], 'the refresh was attempted first')
  assert.equal(h.ended(), 1)
})

test('other errors surface the server code, message and fields without a retry', async () => {
  const h = harness({
    responses: [json({ error: 'validation_error', message: 'Check the highlighted fields.', fields: { name: 'Required.' } }, 400)],
  })

  await assert.rejects(request('/contacts', { method: 'POST', json: {} }, h.deps), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 400)
    assert.equal(error.code, 'validation_error')
    assert.deepEqual(error.fields, { name: 'Required.' })
    return true
  })
  assert.equal(h.calls.length, 1)
  assert.equal(h.ended(), 0)
})

test('204 answers with undefined rather than parsing an empty body', async () => {
  const h = harness({ responses: [new Response(null, { status: 204 })] })
  assert.equal(await request('/contacts/c-1', { method: 'DELETE' }, h.deps), undefined)
})
