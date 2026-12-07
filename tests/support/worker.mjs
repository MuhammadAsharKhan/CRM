// Runs the real Worker (bundled from src/worker/index.ts) in-process against a
// real SQLite database, so tests can drive HTTP and then read the database to
// assert what actually landed. No dev server, no wrangler.
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { applyMigrations, d1FromSqlite } from './d1.mjs'
import { DEFAULT_USER, TEST_EMULATOR_HOST, TEST_PROJECT_ID, makeIdToken } from './token.mjs'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
export const ORIGIN = 'http://crm.test'

let bundlePath
// Memoised promise: two suites in one file each call createHarness, and running
// the esbuild step twice races on the output file.
let bundling

async function bundleWorker() {
  if (!bundling) {
    bundling = (async () => {
      const scratch = mkdtempSync(join(tmpdir(), 'crm-worker-'))
      bundlePath = join(scratch, 'worker.mjs')
      await build({
        entryPoints: [join(root, 'src/worker/index.ts')],
        bundle: true,
        format: 'esm',
        platform: 'node',
        outfile: bundlePath,
        logLevel: 'silent',
      })
      return bundlePath
    })()
  }
  return bundling
}

/** The subset of R2 the Worker uses, kept in memory. */
class MemoryBucket {
  objects = new Map()

  async put(key, value, options = {}) {
    const bytes = value instanceof ReadableStream ? new Uint8Array(await new Response(value).arrayBuffer()) : new Uint8Array(value)
    this.objects.set(key, { bytes, contentType: options.httpMetadata?.contentType ?? 'application/octet-stream' })
  }

  async get(key) {
    const object = this.objects.get(key)
    if (!object) return null
    return {
      key,
      size: object.bytes.length,
      body: new Response(object.bytes).body,
      httpMetadata: { contentType: object.contentType },
    }
  }

  async delete(keys) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.objects.delete(key)
  }
}

export async function createHarness() {
  const file = await bundleWorker()
  const { default: worker } = await import(pathToFileURL(file).href)
  const app = worker
  const db = d1FromSqlite()
  applyMigrations(db, join(root, 'migrations'))
  const bucket = new MemoryBucket()
  const env = {
    DB: db,
    FILES: bucket,
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
    INSTANCE_ID: 'test',
    // Emulator mode: the same verification code path, without fetching keys.
    FIREBASE_PROJECT_ID: TEST_PROJECT_ID,
    FIREBASE_AUTH_EMULATOR_HOST: TEST_EMULATOR_HOST,
  }
  // waitUntil work is collected so a test can await what a request scheduled.
  const pending = []
  const executionCtx = {
    waitUntil(promise) {
      pending.push(Promise.resolve(promise))
    },
    passThroughOnException() {},
  }

  let caller = DEFAULT_USER

  /** Switch the account subsequent requests act as. */
  function actAs(user) {
    caller = user
    return caller
  }

  async function request(path, init = {}) {
    const { json, headers, body, token, ...rest } = init
    const authorization = token === null ? {} : { authorization: `Bearer ${token ?? makeIdToken(caller)}` }
    const response = await app.fetch(
      new Request(`${ORIGIN}/api${path}`, {
        ...rest,
        headers: {
          origin: ORIGIN,
          accept: 'application/json',
          ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
          ...authorization,
          ...(headers ?? {}),
        },
        body: json !== undefined ? JSON.stringify(json) : body,
      }),
      env,
      executionCtx,
    )
    const text = await response.text()
    let parsed = null
    try {
      parsed = text ? JSON.parse(text) : null
    } catch {
      parsed = text
    }
    return { status: response.status, body: parsed, headers: response.headers }
  }

  async function upload(path, { bytes, name, type, fields = {} }) {
    const form = new FormData()
    form.set('file', new File([bytes], name, { type }))
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    return request(path, { method: 'POST', body: form })
  }

  const sql = (statement, ...params) => db.sqlite.prepare(statement).all(...params)
  const one = (statement, ...params) => db.sqlite.prepare(statement).get(...params)

  /** Changes the signed-in user's role in this workspace. */
  function setRole(role) {
    db.sqlite.prepare(`UPDATE memberships SET role = ? WHERE user_id = ?`).run(role, caller.uid)
  }

  const me = async () => (await request('/me')).body

  /** Fires one Cron Trigger exactly as the platform would. */
  async function cron(pattern) {
    await app.scheduled(
      { cron: pattern, type: 'scheduled', scheduledTime: Date.now(), noRetry() {} },
      env,
      executionCtx,
    )
    // The handler defers to waitUntil; wait for those jobs before returning.
    while (pending.length) await Promise.all(pending.splice(0))
  }

  return { app, worker, db, bucket, env, request, upload, cron, sql, one, setRole, me, actAs, caller: () => caller }
}

/** A real 1×1 PNG, so magic-byte sniffing sees an image. */
export function pngBytes() {
  return Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
    (ch) => ch.charCodeAt(0),
  )
}
