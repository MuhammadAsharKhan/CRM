#!/usr/bin/env node
// Fails when the database schema is not the one the code expects.
//
//   node scripts/check-schema.mjs            → local D1 (Miniflare state)
//   node scripts/check-schema.mjs --remote   → the deployed database (CI guard)
//
// `SCHEMA_VERSION` in src/worker/db.ts is the single source of truth for the
// version the Worker demands; `schema_migrations` is what the database has.
// A deploy that runs before its migrations would answer 503 migration_required
// for every request, so the deploy workflow runs this after `migrate:remote`
// and stops if the two numbers disagree.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const remote = process.argv.includes('--remote')

const source = readFileSync(join(root, 'src/worker/db.ts'), 'utf8')
const expected = Number(/export const SCHEMA_VERSION = (\d+)/.exec(source)?.[1])
if (!Number.isInteger(expected)) {
  console.error('✖ could not read SCHEMA_VERSION from src/worker/db.ts')
  process.exit(2)
}

let applied = 0
let failure = null
try {
  const out = execFileSync(
    process.execPath,
    [
      join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
      'd1',
      'execute',
      'crm',
      remote ? '--remote' : '--local',
      '--json',
      '--command',
      'SELECT MAX(version) AS version FROM schema_migrations',
    ],
    { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  )
  const start = out.indexOf('[')
  const rows = start === -1 ? [] : (JSON.parse(out.slice(start))[0]?.results ?? [])
  applied = rows.length ? Number(rows[0].version) : 0
} catch (error) {
  // A database without schema_migrations is version 0, which is a mismatch too.
  failure = String(error.stderr ?? error.message ?? '').trim()
}

if (failure && !/no such table/i.test(failure)) {
  console.error(`✖ could not read schema_migrations (${remote ? 'remote' : 'local'}):\n${failure}`)
  process.exit(2)
}

if (applied !== expected) {
  console.error(
    `✖ schema mismatch (${remote ? 'remote' : 'local'}): code expects ${expected}, database has ${applied}. ` +
      `Run ${remote ? 'npm run migrate:remote' : 'npm run migrate'} first.`,
  )
  process.exit(1)
}

console.log(`✔ schema up to date (${remote ? 'remote' : 'local'}): version ${applied}`)
