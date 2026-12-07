// Redaction: everything that leaves the process as a log line or an error report
// passes through `redact`, so a token, an email or a pasted blob cannot reach a
// sink in clear text even when a caller forgets to be careful.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), 'crm-redaction-'))

let observability

before(async () => {
  const { build } = await import('esbuild')
  const outfile = join(scratch, 'observability.mjs')
  await build({
    entryPoints: [join(root, 'src/shared/observability.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  observability = await import(pathToFileURL(outfile).href)
})

after(() => rmSync(scratch, { recursive: true, force: true }))

test('email addresses are replaced', () => {
  const output = observability.redact('Invite sent to jane.doe+team@example.co.uk and bob@test.dev')
  assert.doesNotMatch(output, /jane\.doe|bob@test\.dev/)
  assert.equal(output, 'Invite sent to [email] and [email]')
})

test('bearer tokens never survive', () => {
  const token = 'eyJhbGciOiJSUzI1NiIsImtpZCI6ImFiYyJ9.eyJzdWIiOiJsb2NhbC11c2VyIn0.c2lnbmF0dXJl'
  for (const line of [`Authorization: Bearer ${token}`, `authorization: bearer ${token}`]) {
    const output = observability.redact(line)
    assert.doesNotMatch(output, /eyJhbGciOiJSUzI1NiI/)
    assert.doesNotMatch(output, /c2lnbmF0dXJl/)
    assert.match(output, /\[redacted\]/)
  }
})

test('named secrets are redacted whatever the spelling', () => {
  const cases = [
    'password=hunter2hunter2',
    'token: abcdef123456',
    'api_key=live_1234567890',
    'api-key: live_1234567890',
    'secret=whsec_abcdefgh',
    'authorization=Basic dXNlcjpwYXNz',
    'idempotency-key: 4f1c2d3e-aaaa-bbbb-cccc-1234567890ab',
  ]
  for (const line of cases) {
    const output = observability.redact(line)
    assert.match(output, /\[redacted\]|\[blob\]/, `${line} was not redacted: ${output}`)
    assert.doesNotMatch(output, /hunter2hunter2|abcdef123456|live_1234567890|whsec_abcdefgh|dXNlcjpwYXNz|4f1c2d3e-aaaa/, line)
  }
})

test('long opaque blobs (tokens, hashes, pasted keys) are replaced', () => {
  const blob = 'A'.repeat(80)
  const output = observability.redact(`payload ${blob} end`)
  assert.doesNotMatch(output, /AAAAAAAAAAAAAAAAAAAA/)
  assert.match(output, /\[blob\]/)
})

test('ordinary text survives, and very long messages are capped', () => {
  assert.equal(observability.redact('Deal moved to proposal for Acme Robotics'), 'Deal moved to proposal for Acme Robotics')
  const long = 'the webhook could not be reached '.repeat(100)
  assert.equal(observability.redact(long).length, 500)
  assert.equal(observability.redact(long, 40).length, 40)
  // An unbroken 64+ character run is treated as a key or hash, not as prose.
  assert.equal(observability.redact('x'.repeat(2000)), '[blob]')
})

test('redactFields walks string fields and leaves numbers and booleans alone', () => {
  const out = observability.redactFields({
    email: 'someone@example.test',
    status: 201,
    ok: true,
    nothing: null,
    skipped: undefined,
    token: 'abcdef123456',
    password: 'hunter2',
    apiKey: 'sk_live_123',
    idempotencyKey: 'key-1234',
    path: '/api/contacts',
  })
  assert.equal(out.email, '[email]')
  assert.equal(out.status, 201)
  assert.equal(out.ok, true)
  assert.equal(out.nothing, null)
  assert.equal('skipped' in out, false)
  assert.equal(out.token, '[redacted]', 'a credential-named field is redacted whatever its value')
  assert.equal(out.password, '[redacted]')
  assert.equal(out.apiKey, '[redacted]')
  assert.equal(out.idempotencyKey, '[redacted]')
  assert.equal(out.path, '/api/contacts', 'non-secret fields keep their value')
})
