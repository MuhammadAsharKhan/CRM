#!/usr/bin/env node
/**
 * Step 8 checks: request ids, the extended health payload and client error intake.
 *
 *   npm run dev -- --port 5280 --strictPort
 *   node scripts/dev/observability-check.mjs
 *
 * Log redaction is asserted separately against the dev-server output (the script
 * prints the marker to grep for).
 */
const BASE = process.env.CRM_URL ?? 'http://localhost:5280'
const MARK = `OBS-${Date.now().toString(36)}`
const SECRET_EMAIL = 'leak-check@example.com'
const SECRET_TOKEN = 'token=abcdef1234567890'
const results = []

const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const sameOrigin = { origin: BASE, referer: `${BASE}/` }

async function postClientError(body, headers = {}) {
  const response = await fetch(`${BASE}/api/client-errors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...sameOrigin, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  return response
}

async function main() {
  const health = await fetch(`${BASE}/api/health`)
  const body = await health.json()
  if (health.status !== 200) throw new Error(`health is not reachable at ${BASE}`)

  // ---- health ---------------------------------------------------------------
  check('health ok', body.ok === true && body.status === 'ok', `${body.status}`)
  check('health reports the app version', typeof body.appVersion === 'string' && /^\d+\.\d+\.\d+/.test(body.appVersion), body.appVersion)
  check('health reports the schema version', body.schemaVersion === 5 && body.appliedSchemaVersion === 5, `${body.schemaVersion}/${body.appliedSchemaVersion}`)
  check('health reports the instance id', typeof body.instanceId === 'string' && body.instanceId.length > 0, body.instanceId)
  check('health reports binding status', body.checks?.database?.status === 'ok' && body.checks?.storage?.status === 'ok' && body.checks?.assets?.status === 'ok', JSON.stringify(body.checks))
  check('health carries a checkedAt timestamp', !Number.isNaN(Date.parse(body.checkedAt ?? '')))
  const healthText = JSON.stringify(body)
  check('health contains no customer data', !/contacts|deals|companies|@/.test(healthText.replace(body.instanceId, '')))
  check('health is not cached', (health.headers.get('cache-control') ?? '').includes('no-store'))

  // ---- request ids ----------------------------------------------------------
  const echoed = await fetch(`${BASE}/api/health`, { headers: { 'X-Request-Id': 'obs-check-0001' } })
  check('a supplied request id is echoed', echoed.headers.get('x-request-id') === 'obs-check-0001', echoed.headers.get('x-request-id') ?? 'none')

  const first = await fetch(`${BASE}/api/health`)
  const second = await fetch(`${BASE}/api/health`)
  const firstId = first.headers.get('x-request-id')
  const secondId = second.headers.get('x-request-id')
  check('a request id is generated when missing', /^[0-9a-f-]{36}$/.test(firstId ?? ''), firstId ?? 'none')
  check('request ids are unique per request', Boolean(firstId) && firstId !== secondId)

  const garbage = await fetch(`${BASE}/api/health`, { headers: { 'X-Request-Id': 'no spaces allowed <script>' } })
  check('a malformed request id is replaced', /^[0-9a-f-]{36}$/.test(garbage.headers.get('x-request-id') ?? ''), garbage.headers.get('x-request-id') ?? 'none')

  const asset = await fetch(`${BASE}/favicon.svg`)
  check('asset responses carry a request id', Boolean(asset.headers.get('x-request-id')))
  check('API logs are addressable: error responses carry the id', (await fetch(`${BASE}/api/nope`)).headers.get('x-request-id') !== null)

  // ---- client error intake --------------------------------------------------
  const accepted = await postClientError({
    message: `${MARK} boom for ${SECRET_EMAIL} ${SECRET_TOKEN}`,
    stack: `Error: boom\n    at Client (app.js:1:1) ${SECRET_EMAIL}`,
    route: '/deals',
    level: 'error',
  })
  check('client error report accepted', accepted.status === 204, `${accepted.status}`)

  const tooLong = await postClientError({ message: 'x'.repeat(2001) })
  check('oversized client error message rejected', tooLong.status === 400, `${tooLong.status}`)

  const tooShort = await postClientError({ message: '' })
  check('empty client error message rejected', tooShort.status === 400, `${tooShort.status}`)

  const malformed = await postClientError('{not json')
  check('malformed client error body rejected', malformed.status === 400, `${malformed.status}`)

  const crossOrigin = await fetch(`${BASE}/api/client-errors`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ message: 'cross origin' }),
  })
  check('cross-origin client error refused', crossOrigin.status === 403, `${crossOrigin.status}`)

  console.log(`\nLOG_MARKER ${MARK} (email must appear as [email], token as [redacted])`)
}

main()
  .catch((error) => check('script completed', false, error.message))
  .finally(() => {
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
