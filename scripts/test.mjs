#!/usr/bin/env node
/**
 * Test runner: `bun test` does not run on this machine (and the project does not
 * use Bun as a runtime), so the suite is node:test against a real Worker.
 *
 *   1. applies migrations to the local D1 database (idempotent)
 *   2. starts the dev server on a dedicated port
 *   3. runs `node --test` serially against it
 *   4. stops the server and forwards the exit code
 *
 * `npm test` runs this; `npm run test:unit` runs the files without a server
 * (schemas and migrations only).
 */
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const PORT = Number(process.env.CRM_TEST_PORT ?? 5299)
const BASE = `http://127.0.0.1:${PORT}`
const isWindows = process.platform === 'win32'

function run(command, args, env = {}) {
  // No shell: process.execPath contains spaces on Windows ("C:\Program Files\…").
  return spawnSync(command, args, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } })
}

// Tenant scoping is a lint, not a test: it must fail before any test runs.
console.log('▶ checking every tenant-owned SQL statement filters workspace_id')
const tenantSql = run(process.execPath, ['scripts/check-tenant-sql.mjs'])
if (tenantSql.status !== 0) {
  console.error('✖ a statement touching workspace-owned rows is not workspace-scoped')
  process.exit(tenantSql.status ?? 1)
}

// The control plane is a separate surface with its own lint: a forbidden table
// name in src/worker/routes/platform.ts must fail before the server starts.
console.log('▶ checking the platform API cannot return customer content')
const controlPlane = run(process.execPath, ['scripts/check-control-plane.mjs'])
if (controlPlane.status !== 0) {
  console.error('✖ a platform statement could expose tenant record contents')
  process.exit(controlPlane.status ?? 1)
}

// Own Miniflare state, wiped per run: a developer's `npm run dev` serves the same
// local D1/R2 otherwise, and two processes on one state directory lock each
// other mid-suite. `CRM_PERSIST_STATE` is read by vite.config.ts.
const persistDir = join(root, '.tmp', 'test-state')
rmSync(persistDir, { recursive: true, force: true })

console.log('▶ applying migrations to the local database')
const migrate = run(process.execPath, ['scripts/migrate.mjs', '--persist-to', persistDir])
if (migrate.status !== 0) {
  console.error('✖ migrations failed; tests need an up-to-date local database')
  process.exit(migrate.status ?? 1)
}

mkdirSync(join(root, '.tmp'), { recursive: true })

// The Worker verifies real Firebase ID tokens. Tests mint unsigned emulator
// tokens (the same claims, no signature), so the dev server must be told it is
// talking to the Auth emulator. `.dev.vars` is Cloudflare's local-only env file;
// a developer's own copy is backed up and restored on exit.
const devVarsPath = join(root, '.dev.vars')
const devVarsBackup = join(root, '.tmp', 'dev.vars.backup')
const hadDevVars = existsSync(devVarsPath)
if (hadDevVars) copyFileSync(devVarsPath, devVarsBackup)
writeFileSync(
  devVarsPath,
  'FIREBASE_PROJECT_ID=crm-test-project\nFIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099\nSUPERADMIN_EMAILS=ops@example.test\n',
)

function restoreDevVars() {
  if (hadDevVars) copyFileSync(devVarsBackup, devVarsPath)
  else rmSync(devVarsPath, { force: true })
}

const logPath = join(root, '.tmp', 'test-server.log')
const log = openSync(logPath, 'a')

console.log(`▶ starting dev server on ${BASE}`)
const server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
  cwd: root,
  stdio: ['ignore', log, log],
  env: { ...process.env, BROWSER: 'none', CRM_PERSIST_STATE: persistDir },
})

function stopServer() {
  if (server.exitCode !== null || server.killed) return
  if (isWindows) {
    spawnSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' })
  } else {
    try {
      process.kill(-server.pid, 'SIGTERM')
    } catch {
      server.kill('SIGTERM')
    }
  }
}

process.on('exit', () => {
  stopServer()
  restoreDevVars()
})
process.on('SIGINT', () => {
  stopServer()
  restoreDevVars()
  process.exit(130)
})

async function waitForHealth(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) return true
    } catch {
      /* not up yet */
    }
    if (server.exitCode !== null) return false
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return false
}

if (!(await waitForHealth())) {
  console.error(`✖ server did not become healthy; see ${logPath}`)
  stopServer()
  process.exit(1)
}

console.log('▶ running node --test')
const files = readdirSync(join(root, 'tests'))
  .filter((file) => file.endsWith('.test.mjs'))
  .sort()
  .map((file) => `tests/${file}`)

const tests = run(process.execPath, ['--test', '--test-concurrency=1', ...files], {
  CRM_URL: BASE,
})
stopServer()
restoreDevVars()
console.log(tests.status === 0 ? '✔ all tests passed' : `✖ tests failed (exit ${tests.status})`)
process.exit(tests.status ?? 1)
