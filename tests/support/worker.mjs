// Runs the real Worker (bundled from src/worker/index.ts) in-process against a
// real SQLite database, so tests can drive HTTP and then read the database to
// assert what actually landed. No dev server, no wrangler.
import { build } from 'esbuild'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { applyMigrations, d1FromSqlite } from './d1.mjs'

const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
export const ORIGIN = 'http://crm.test'

let bundlePath

async function bundleWorker() {
  if (!bundlePath) {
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
  }
  return bundlePath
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
  const { default: app } = await import(pathToFileURL(file).href)
  const db = d1FromSqlite()
  applyMigrations(db, join(root, 'migrations'))
  const bucket = new MemoryBucket()
  const env = {
    DB: db,
    FILES: bucket,
    ASSETS: { fetch: async () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }) },
    INSTANCE_ID: 'test',
  }
  const executionCtx = { waitUntil() {}, passThroughOnException() {} }

  async function request(path, init = {}) {
    const { json, headers, body, ...rest } = init
    const response = await app.fetch(
      new Request(`${ORIGIN}/api${path}`, {
        ...rest,
        headers: {
          origin: ORIGIN,
          accept: 'application/json',
          ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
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
    db.sqlite.prepare(`UPDATE memberships SET role = ? WHERE user_id = 'local-user'`).run(role)
  }

  const me = async () => (await request('/me')).body

  return { app, db, bucket, request, upload, sql, one, setRole, me, env }
}

/** A real 1×1 PNG, so magic-byte sniffing sees an image. */
export function pngBytes() {
  return Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
    (ch) => ch.charCodeAt(0),
  )
}
