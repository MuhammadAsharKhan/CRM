#!/usr/bin/env node
// Applies migrations/*.sql in order and records them in schema_migrations.
//
//   npm run migrate          → local D1 (Miniflare state under .wrangler/)
//   npm run migrate:remote   → the deployed D1 database (needs wrangler auth)
//   npm run migrate -- --persist-to <dir>   → an isolated local state directory
//   npm run migrate -- --to 5               → stop after version 5 (tests, staged rollouts)
//
// Each file is applied once. The version is the leading number of the filename;
// the migrations table is created here so the first run needs no bootstrap step.
import { execSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const database = 'crm'
const target = process.argv.includes('--remote') ? '--remote' : '--local'
const persistIndex = process.argv.indexOf('--persist-to')
const persist = persistIndex > -1 ? ` --persist-to "${process.argv[persistIndex + 1]}"` : ''
const toIndex = process.argv.indexOf('--to')
const upTo = toIndex > -1 ? Number(process.argv[toIndex + 1]) : Infinity
if (Number.isNaN(upTo)) {
  console.error('--to needs a migration version, e.g. --to 5')
  process.exit(2)
}

function wrangler(args) {
  return execSync(`npx wrangler d1 execute ${database} ${target}${persist} ${args}`, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function query(sql) {
  const out = wrangler(`--json --command "${sql.replace(/"/g, '\\"')}"`)
  const start = out.indexOf('[')
  if (start === -1) return []
  try {
    const parsed = JSON.parse(out.slice(start))
    return parsed[0]?.results ?? []
  } catch {
    return []
  }
}

function command(sql) {
  wrangler(`--json --command "${sql.replace(/"/g, '\\"')}"`)
}

function applyFile(file) {
  wrangler(`--file="migrations/${file}"`)
}


command(
  'CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)',
)

const applied = new Set(query('SELECT version FROM schema_migrations').map((row) => Number(row.version)))
const files = readdirSync(join(root, 'migrations'))
  .filter((file) => file.endsWith('.sql'))
  .sort()

let ran = 0
for (const file of files) {
  const version = Number(file.slice(0, 4))
  if (!Number.isInteger(version)) {
    console.error(`Skipping ${file}: expected a leading migration number, e.g. 0002_add_x.sql`)
    process.exitCode = 1
    continue
  }
  if (version > upTo) {
    console.log(`… ${file} held back (--to ${upTo})`)
    continue
  }
  if (applied.has(version)) {
    console.log(`— ${file} already applied`)
    continue
  }
  console.log(`▶ ${file}`)
  applyFile(file)
  const name = file.replace(/^\d+_/, '').replace(/\.sql$/, '')
  command(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (${version}, '${name}', ${Date.now()})`)
  ran += 1
}

console.log(
  ran === 0
    ? `Schema up to date (${files.length} migration(s), ${target.replace('--', '')}).`
    : `Applied ${ran} migration(s); ${files.length} total (${target.replace('--', '')}).`,
)
