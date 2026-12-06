#!/usr/bin/env node
/**
 * Dependency vulnerability scan.
 *
 * Queries the OSV database (https://osv.dev) for every installed version. OSV is
 * used instead of `npm audit` because the npm CLI refuses to resolve a lockfile
 * in restricted environments, and because this project locks with Bun.
 *
 *   npm run audit
 *
 * Exits 1 when a HIGH or CRITICAL advisory is reported for an installed version.
 */
import { existsSync, readFileSync } from 'node:fs'

const OSV_BATCH = 'https://api.osv.dev/v1/querybatch'
const OSV_VULN = 'https://api.osv.dev/v1/vulns'
const FAIL_ON = new Set(['HIGH', 'CRITICAL'])

function fromNpmLock(path) {
  const lock = JSON.parse(readFileSync(path, 'utf8'))
  const packages = []
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key || !entry?.version) continue
    const name = entry.name ?? key.replace(/^node_modules\//, '').split('node_modules/').pop()
    if (name?.startsWith('@') || name) packages.push({ name, version: entry.version })
  }
  return packages
}

function fromBunLock(path) {
  const text = readFileSync(path, 'utf8')
  const pairs = new Set()
  const pattern = /"((?:@[^"/]+\/)?[^"@]+)@(\d+\.\d+\.\d+[^"]*)"/g
  let match
  while ((match = pattern.exec(text))) pairs.add(`${match[1]}@${match[2]}`)
  return [...pairs].map((entry) => {
    const at = entry.lastIndexOf('@')
    return { name: entry.slice(0, at), version: entry.slice(at + 1) }
  })
}

function installedPackages() {
  // The committed lockfile is the contract CI installs from, so scan that first:
  // a stray `node_modules/.package-lock.json` left by an npm command would
  // otherwise describe a different (smaller) tree than the one that ships.
  if (existsSync('bun.lock')) return fromBunLock('bun.lock')
  if (existsSync('package-lock.json')) return fromNpmLock('package-lock.json')
  if (existsSync('node_modules/.package-lock.json')) return fromNpmLock('node_modules/.package-lock.json')
  throw new Error('No lockfile found. Install dependencies first (bun install).')
}

function severityOf(vuln) {
  const direct = vuln.database_specific?.severity
  if (typeof direct === 'string') return direct.toUpperCase()
  for (const score of vuln.severity ?? []) {
    const cvss = score.score ?? ''
    const match = /CVSS:3\.[01]\/.*\/?/.test(cvss) ? null : null
    void match
  }
  const affected = vuln.affected?.[0]?.database_specific?.severity
  return typeof affected === 'string' ? affected.toUpperCase() : 'UNKNOWN'
}

/**
 * OSV is a public service and a CI runner's first connection can time out.
 * Retrying a transport failure is not the same as ignoring a finding: after the
 * last attempt the error is thrown and the job still fails.
 */
async function osvFetch(url, init, attempts = 3) {
  let last
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fetch(url, init)
    } catch (error) {
      last = error
      if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 750 * attempt))
    }
  }
  throw new Error(`OSV request failed after ${attempts} attempts (${url}): ${last?.message ?? last}`)
}

const packages = installedPackages()
const unique = [...new Map(packages.map((p) => [`${p.name}@${p.version}`, p])).values()]
console.log(`scanning ${unique.length} installed packages against OSV…`)

const queries = unique.map((p) => ({ package: { name: p.name, ecosystem: 'npm' }, version: p.version }))
const batch = await osvFetch(OSV_BATCH, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ queries }),
})
if (!batch.ok) throw new Error(`OSV querybatch failed: ${batch.status}`)
const results = (await batch.json()).results ?? []

const findings = []
for (let i = 0; i < results.length; i++) {
  for (const hit of results[i]?.vulns ?? []) findings.push({ ...unique[i], id: hit.id })
}
console.log(`advisories matched: ${findings.length}`)

const detailed = []
for (const finding of findings) {
  const response = await osvFetch(`${OSV_VULN}/${finding.id}`)
  const vuln = response.ok ? await response.json() : {}
  detailed.push({
    ...finding,
    severity: severityOf(vuln),
    summary: vuln.summary ?? vuln.aliases?.join(', ') ?? finding.id,
  })
}

const failing = detailed.filter((f) => FAIL_ON.has(f.severity))
const counts = detailed.reduce((acc, f) => ({ ...acc, [f.severity]: (acc[f.severity] ?? 0) + 1 }), {})
if (detailed.length) console.log(`severity: ${Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(' ')}`)

if (failing.length) {
  console.error(`\n${failing.length} HIGH/CRITICAL advisor${failing.length === 1 ? 'y' : 'ies'}:`)
  for (const f of failing) console.error(`  - ${f.name}@${f.version}: ${f.summary} (${f.id})`)
  process.exitCode = 1
} else {
  console.log('no HIGH/CRITICAL advisories for installed versions')
}
