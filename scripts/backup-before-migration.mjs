#!/usr/bin/env node
/**
 * Pre-migration backup. Run this *before* any workspace migration.
 *
 *   node scripts/backup-before-migration.mjs            # local D1 + local R2 manifest
 *   node scripts/backup-before-migration.mjs --remote    # deployed D1 + bucket listing
 *
 * Writes backups/<timestamp>/:
 *   d1.sql              full SQL export
 *   manifest.json       row counts, per-owner counts, R2 object list (remote) or
 *                       the files table (local, where R2 cannot be listed)
 *   r2-objects.json     object keys/sizes from the bucket (remote only)
 *
 * Nothing is deleted or modified; this script only reads.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const remote = process.argv.includes('--remote')
const target = remote ? '--remote' : '--local'
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const outDir = join(root, 'backups', `${stamp}${remote ? '-remote' : '-local'}`)
const wrangler = join(root, 'node_modules', 'wrangler', 'bin', 'wrangler.js')

mkdirSync(outDir, { recursive: true })

function run(args, { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, [wrangler, ...args], { cwd: root, encoding: 'utf8' })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  if (result.status !== 0 && !allowFailure) {
    console.error(output.slice(0, 2000))
    throw new Error(`wrangler ${args.join(' ')} failed (${result.status})`)
  }
  return { status: result.status, output }
}

function query(sql) {
  const { output } = run(['d1', 'execute', 'crm', target, '--json', '--command', sql])
  const start = output.indexOf('[')
  if (start === -1) throw new Error(`no JSON from wrangler: ${output.slice(0, 400)}`)
  return JSON.parse(output.slice(start))[0].results ?? []
}

console.log(`▶ exporting ${remote ? 'remote' : 'local'} D1 to ${outDir}/d1.sql`)
run(['d1', 'export', 'crm', target, '--output', join(outDir, 'd1.sql')])

const tables = ['workspaces', 'companies', 'contacts', 'deals', 'activities', 'tasks', 'files']
const counts = {}
for (const table of tables) {
  const rows = query(`SELECT COUNT(*) AS n FROM ${table}`)
  counts[table] = Number(rows[0]?.n ?? 0)
}

const owners = query(`SELECT owner_sub, name, seeded_at, created_at FROM workspaces ORDER BY owner_sub`)

const manifest = {
  createdAt: new Date().toISOString(),
  mode: remote ? 'remote' : 'local',
  schemaVersion: query('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations')[0]?.version ?? 0,
  tables: counts,
  workspaces: owners,
}

if (remote) {
  console.log('▶ listing R2 objects')
  const listing = run(['r2', 'object', 'list', 'crm-files', '--json'], { allowFailure: true })
  writeFileSync(join(outDir, 'r2-objects.json'), listing.output)
  const parsed = listing.output.includes('[') ? listing.output.slice(listing.output.indexOf('[')) : '[]'
  try {
    manifest.r2Objects = JSON.parse(parsed).length
  } catch {
    manifest.r2Objects = null
  }
} else {
  // Local Miniflare R2 has no listing command; the rows are the authoritative list.
  manifest.filesRows = query('SELECT id, key, size FROM files ORDER BY id')
  manifest.note = 'Local R2 objects cannot be listed; files rows are recorded instead.'
}

writeFileSync(join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`✔ backup written to ${outDir}`)
console.log(`  tables: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}`)
console.log(`  workspaces: ${owners.length}, schema version: ${manifest.schemaVersion}`)
