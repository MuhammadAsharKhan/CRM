#!/usr/bin/env node
/**
 * Step 7 checks: security headers, origin enforcement, rate limiting and upload
 * content sniffing. Creates and deletes its own records.
 *
 *   npm run dev -- --port 5280 --strictPort
 *   node scripts/dev/security-check.mjs
 */
const BASE = process.env.CRM_URL ?? 'http://localhost:5280'
const MARK = `SC-${Date.now().toString(36)}`
const results = []
const created = []

const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const sameOrigin = { origin: BASE, referer: `${BASE}/` }

async function jsonCall(path, init = {}) {
  const { json, headers, ...rest } = init
  const response = await fetch(`${BASE}/api${path}`, {
    ...rest,
    headers: { 'content-type': 'application/json', ...sameOrigin, ...(headers ?? {}) },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  })
  let body = null
  try {
    body = await response.json()
  } catch {
    /* empty */
  }
  return { status: response.status, body, headers: response.headers }
}

const PNG_1PX = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (ch) => ch.charCodeAt(0),
)

async function upload(kind, headers, bytes, filename, mime, fields = {}) {
  const form = new FormData()
  form.set('file', new File([bytes], filename, { type: mime }))
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  const response = await fetch(`${BASE}/api${kind}`, { method: kind.includes('avatar') ? 'PUT' : 'POST', headers: { ...sameOrigin, ...headers }, body: form })
  let body = null
  try {
    body = await response.json()
  } catch {
    /* empty */
  }
  return { status: response.status, body, headers: response.headers }
}

async function main() {
  const health = await fetch(`${BASE}/api/health`)
  if (!health.ok) throw new Error(`dev server not reachable at ${BASE}`)

  // ---- headers --------------------------------------------------------------
  const apiHeaders = health.headers
  check('API sends X-Content-Type-Options: nosniff', apiHeaders.get('x-content-type-options') === 'nosniff')
  check('API sends a CSP with default-src self', (apiHeaders.get('content-security-policy') ?? '').includes("default-src 'self'"))
  check('API denies framing', apiHeaders.get('x-frame-options') === 'DENY' && (apiHeaders.get('content-security-policy') ?? '').includes("frame-ancestors 'none'"))
  check('API sends Referrer-Policy no-referrer', apiHeaders.get('referrer-policy') === 'no-referrer')
  check('no CORS allow-origin is emitted', apiHeaders.get('access-control-allow-origin') === null)

  const page = await fetch(`${BASE}/`)
  check('HTML page carries the same CSP', (page.headers.get('content-security-policy') ?? '').includes("default-src 'self'"))
  check('HTML page sends Permissions-Policy', (page.headers.get('permissions-policy') ?? '').includes('camera=()'))

  // ---- origin enforcement ---------------------------------------------------
  const noOrigin = await fetch(`${BASE}/api/contacts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  const noOriginBody = await noOrigin.json()
  check('mutation with no Origin is refused', noOrigin.status === 403 && noOriginBody.error === 'forbidden', `${noOrigin.status}`)

  const foreign = await fetch(`${BASE}/api/contacts`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: '{}',
  })
  check('mutation from a foreign Origin is refused', foreign.status === 403)

  const same = await jsonCall('/contacts', { method: 'POST', json: { firstName: `${MARK} Ok` } })
  created.push(same.body?.contact?.id)
  check('same-origin mutation is allowed', same.status === 201, `${same.status}`)

  // ---- rate limiting --------------------------------------------------------
  // 125 requests guarantee a 429 even when the burst straddles a window reset:
  // each window allows 60, so one of the two windows necessarily overflows.
  const overviews = []
  for (let i = 0; i < 125; i++) overviews.push(await fetch(`${BASE}/api/overview`))
  const limited = overviews.filter((r) => r.status === 429)
  const firstLimited = overviews.find((r) => r.status === 429)
  check('overview endpoint is rate limited', limited.length > 0, `${limited.length} × 429`)
  check('429 uses the rate_limited code', firstLimited ? (await firstLimited.clone().json()).error === 'rate_limited' : false)
  check(
    '429 advertises Retry-After and the limit',
    firstLimited ? firstLimited.headers.get('retry-after') !== null && firstLimited.headers.get('x-ratelimit-limit') === '60' : false,
  )

  // ---- uploads --------------------------------------------------------------
  const contactId = same.body?.contact?.id
  const fake = await upload('/files', {}, new TextEncoder().encode('<html>not an image</html>'), 'evil.png', 'image/png', { contactId })
  check('a fake image (text bytes) is rejected', fake.status === 400 && fake.body?.error === 'validation_error', `${fake.status}`)

  const okUpload = await upload('/files', {}, PNG_1PX, 'pixel.png', 'image/png', { contactId })
  if (okUpload.body?.file?.id) created.push(`file:${okUpload.body.file.id}`)
  check('a real PNG uploads', okUpload.status === 201, `${okUpload.status}`)
  check('stored MIME comes from the bytes', okUpload.body?.file?.mime === 'image/png', okUpload.body?.file?.mime ?? '')

  // Declared as plain text but actually CSV: the sniffed type wins.
  const textFile = await upload('/files', {}, new TextEncoder().encode('name,amount\nacme,10\n'), 'rows.csv', 'text/plain', { contactId })
  if (textFile.body?.file?.id) created.push(`file:${textFile.body.file.id}`)
  check('a CSV is stored with its sniffed type', textFile.status === 201 && textFile.body?.file?.mime === 'text/csv', `${textFile.status} ${textFile.body?.file?.mime ?? ''}`)

  if (textFile.body?.file?.id) {
    const download = await fetch(`${BASE}/api/files/${textFile.body.file.id}`)
    check('non-image downloads are forced to attachment', (download.headers.get('content-disposition') ?? '').startsWith('attachment'))
    check('downloads keep nosniff', download.headers.get('x-content-type-options') === 'nosniff')
  }

  const avatar = await upload(`/files/avatar/${contactId}`, {}, new TextEncoder().encode('not an image'), 'x.gif', 'image/gif')
  check('avatar upload rejects non-image bytes', avatar.status === 400, `${avatar.status}`)

  // ---- cleanup --------------------------------------------------------------
  for (const entry of created) {
    if (typeof entry !== 'string') continue
    if (entry.startsWith('file:')) await jsonCall(`/files/${entry.slice(5)}`, { method: 'DELETE' })
    else await jsonCall(`/contacts/${entry}`, { method: 'DELETE' })
  }
  const leftovers = await jsonCall(`/contacts?q=${encodeURIComponent(MARK)}&pageSize=20`)
  check('fixture cleaned up', (leftovers.body?.items ?? []).length === 0, `${leftovers.body?.items?.length ?? 0} left`)
}

main()
  .catch((error) => check('script completed', false, error.message))
  .finally(() => {
    const failed = results.filter((r) => !r.ok)
    console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
    process.exit(failed.length ? 1 : 0)
  })
