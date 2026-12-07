#!/usr/bin/env node
// Writes the deployment's real D1 and KV ids into wrangler.jsonc.
//
// The committed wrangler.jsonc stays publishable: placeholders only, and no
// account email. Commands that talk to Cloudflare still need the real values,
// so they are supplied at run time:
//
//   CI    the deploy workflow passes them from repository secrets.
//   Local D1_DATABASE_ID=… KV_NAMESPACE_ID=… SUPERADMIN_EMAILS=… \
//           node scripts/inject-ids.mjs
//
// Undo with `git checkout -- wrangler.jsonc`. Nothing here is a credential:
// a database id is useless without CLOUDFLARE_API_TOKEN.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const configPath = join(root, 'wrangler.jsonc')

const d1 = (process.env.D1_DATABASE_ID ?? '').trim()
const kv = (process.env.KV_NAMESPACE_ID ?? '').trim()
const superadmin = (process.env.SUPERADMIN_EMAILS ?? '').trim()

const problems = []
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(d1)) {
  problems.push('D1_DATABASE_ID must be the uuid `npx wrangler d1 list` prints')
}
if (!/^[0-9a-f]{32}$/i.test(kv)) problems.push('KV_NAMESPACE_ID must be the 32-hex id `npx wrangler kv namespace list` prints')
if (!/^[^@\s,]+@[^@\s,]+\.[^@\s,]+$/.test(superadmin)) problems.push('SUPERADMIN_EMAILS must be the address that should operate /platform')
if (problems.length) {
  console.error(`✖ cannot inject deployment ids:\n  - ${problems.join('\n  - ')}`)
  process.exit(1)
}

const before = readFileSync(configPath, 'utf8')
const after = before
  .replace('REPLACE_WITH_YOUR_D1_DATABASE_ID', d1)
  .replace('REPLACE_WITH_YOUR_KV_NAMESPACE_ID', kv)
  .replace('"SUPERADMIN_EMAILS": "you@example.com"', `"SUPERADMIN_EMAILS": "${superadmin}"`)

if (after === before) {
  console.log('· wrangler.jsonc already carries concrete ids, nothing to change')
} else {
  writeFileSync(configPath, after)
  console.log('✔ wrangler.jsonc now points at your D1, KV and operator address')
}
