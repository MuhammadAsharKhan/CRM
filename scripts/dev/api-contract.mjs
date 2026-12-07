#!/usr/bin/env node
/**
 * Step 6 contract checks: shared schemas, stable error codes, mass-assignment
 * protection and idempotent POSTs. Creates and deletes its own records.
 *
 *   npm run dev -- --port 5280 --strictPort
 *   node scripts/dev/api-contract.mjs
 */
const BASE = process.env.CRM_URL ?? 'http://localhost:5280'
const MARK = `AC-${Date.now().toString(36)}`
const results = []
const created = []

const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

async function call(path, init = {}) {
  const { json: payload, headers: extra, ...rest } = init
  const response = await fetch(`${BASE}/api${path}`, {
    ...rest,
    headers: {
      'content-type': 'application/json',
      origin: BASE,
      referer: `${BASE}/`,
      ...(extra ?? {}),
    },
    body: payload !== undefined ? JSON.stringify(payload) : rest.body,
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    /* empty */
  }
  return { status: response.status, body, headers: response.headers }
}

const json = (method, body, headers) => ({ method, json: body, headers })

async function main() {
  const health = await call('/health')
  if (health.status !== 200) throw new Error(`dev server not reachable at ${BASE}`)

  // ---- validation -----------------------------------------------------------
  const missing = await call('/contacts', json('POST', {}))
  check(
    'missing required field → 400 validation_error with a field message',
    missing.status === 400 && missing.body?.error === 'validation_error' && Boolean(missing.body?.fields?.firstName),
    `${missing.status} ${JSON.stringify(missing.body?.fields)}`,
  )

  const longTitle = await call('/companies', json('POST', { name: 'x'.repeat(200) }))
  check(
    'over-long value is rejected instead of silently truncated',
    longTitle.status === 400 && Boolean(longTitle.body?.fields?.name),
    `${longTitle.status}`,
  )

  const badEnum = await call('/contacts', json('POST', { firstName: `${MARK} Enum`, status: 'nope' }))
  check('unknown enum value is rejected', badEnum.status === 400 && Boolean(badEnum.body?.fields?.status))

  const badJson = await fetch(`${BASE}/api/contacts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: BASE, referer: `${BASE}/` },
    body: '{not json',
  })
  const badJsonBody = await badJson.json()
  check('malformed JSON → 400 invalid_json (not a 500)', badJson.status === 400 && badJsonBody.error === 'invalid_json', `${badJson.status}`)

  const missing404 = await call('/contacts/does-not-exist')
  check('missing record → 404 not_found', missing404.status === 404 && missing404.body?.error === 'not_found')

  const activity = await call('/activities', json('POST', { body: '' }))
  check('empty activity body is rejected with a field error', activity.status === 400 && Boolean(activity.body?.fields?.body))

  // ---- mass assignment ------------------------------------------------------
  const injected = await call(
    '/contacts',
    json('POST', {
      firstName: `${MARK} Inject`,
      owner_sub: 'attacker',
      ownerSub: 'attacker',
      role: 'admin',
      billing: 'free',
      version: 99,
      id: 'chosen-id',
      hue: 1,
      createdAt: 1,
    }),
  )
  created.push({ type: 'contacts', id: injected.body?.contact?.id })
  const contact = injected.body?.contact
  check('create ignores protected fields (owner, role, billing, version, id)', injected.status === 201 && contact?.id !== 'chosen-id' && contact?.hue !== 1)
  check('mass-assigned timestamps are ignored', typeof contact?.createdAt === 'number' && contact.createdAt > 1, `createdAt=${contact?.createdAt}`)

  const patched = await call(
    `/contacts/${contact.id}`,
    json('PATCH', { title: 'Updated', owner_sub: 'attacker', createdAt: 5, hue: 7, companyId: null }),
  )
  check('update ignores protected fields', patched.status === 200 && patched.body?.contact?.createdAt === contact.createdAt && patched.body?.contact?.hue === contact.hue)

  // ---- idempotency ----------------------------------------------------------
  const key = `idem-${Date.now()}`
  const first = await call('/deals', json('POST', { title: `${MARK} Idem`, value: 500 }, { 'Idempotency-Key': key }))
  const replay = await call('/deals', json('POST', { title: `${MARK} Idem`, value: 500 }, { 'Idempotency-Key': key }))
  created.push({ type: 'deals', id: first.body?.deal?.id })
  check('first request with an Idempotency-Key creates the deal', first.status === 201, `${first.status}`)
  check('replay returns the same deal', replay.status === 201 && replay.body?.deal?.id === first.body?.deal?.id)
  check('replay is marked with Idempotency-Replayed', replay.headers.get('idempotency-replayed') === 'true')

  const list = await call('/deals?view=list&pageSize=100')
  const copies = list.body.items.filter((d) => d.title === `${MARK} Idem`).length
  check('replay did not create a second row', copies === 1, `${copies} copies`)

  const shortKey = await call('/contacts', json('POST', { firstName: `${MARK} BadKey` }, { 'Idempotency-Key': 'x' }))
  check('invalid Idempotency-Key is rejected', shortKey.status === 400 && shortKey.body?.error === 'validation_error')

  const concurrentKey = `race-${Date.now()}`
  const [a, b] = await Promise.all([
    call('/tasks', json('POST', { title: `${MARK} Race` }, { 'Idempotency-Key': concurrentKey })),
    call('/tasks', json('POST', { title: `${MARK} Race` }, { 'Idempotency-Key': concurrentKey })),
  ])
  const raceIds = [a.body?.task?.id, b.body?.task?.id].filter(Boolean)
  if (a.body?.task?.id) created.push({ type: 'tasks', id: a.body.task.id })
  if (b.body?.task?.id && b.body.task.id !== a.body?.task?.id) created.push({ type: 'tasks', id: b.body.task.id })
  check(
    'two concurrent requests with one key create at most one task',
    new Set(raceIds).size === 1 && [a.status, b.status].every((s) => s === 201 || s === 409),
    `statuses=${a.status},${b.status} ids=${raceIds.length}`,
  )

  // ---- error shape stays generic -------------------------------------------
  const notFoundBody = JSON.stringify(missing404.body)
  check('404 body has no SQL or stack traces', !/SELECT|at .*\.ts|sqlite/i.test(notFoundBody), notFoundBody.slice(0, 60))

  // ---- cleanup --------------------------------------------------------------
  for (const record of created) {
    if (record.id) await call(`/${record.type}/${record.id}`, { method: 'DELETE' })
  }
  const leftovers = await call('/contacts?q=' + encodeURIComponent(MARK) + '&pageSize=50')
  check('fixture cleaned up', (leftovers.body?.items ?? []).length === 0, `${leftovers.body?.items?.length ?? 0} left`)
}

main()
  .catch((error) => check('script completed', false, error.message))
  .finally(() => {
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
