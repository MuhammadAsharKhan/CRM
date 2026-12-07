import type { Context, ExecutionContext, MiddlewareHandler } from 'hono'

import type { ErrorReport, ErrorReportingAdapter } from '../shared/observability'
import { createErrorReporter, redactFields } from '../shared/observability'
import { SCHEMA_VERSION } from './db'
import type { AppContext, Env } from './env'

/** Injected by vite.config.ts at build time; falls back when bundled elsewhere. */
export const APP_VERSION = typeof __APP_VERSION__ === 'undefined' ? '0.0.0' : __APP_VERSION__

const REQUEST_ID = /^[A-Za-z0-9._:-]{8,64}$/

export type LogLevel = 'info' | 'warn' | 'error'

/** One JSON object per line — parseable by `wrangler tail`, Logpush and grep alike. */
export function log(level: LogLevel, event: string, fields: Record<string, string | number | boolean | null | undefined> = {}) {
  const line = JSON.stringify({ level, event, ts: new Date().toISOString(), ...redactFields(fields) })
  if (level === 'error') console.error(line)
  else if (level === 'warn') console.warn(line)
  else console.log(line)
}

/** Stable identity for this deployment: env var, else the hostname, else `local`. */
export function instanceId(env: Env, url?: string): string {
  if (env.INSTANCE_ID) return env.INSTANCE_ID.slice(0, 64)
  if (url) {
    try {
      return new URL(url).host.slice(0, 64)
    } catch {
      /* fall through */
    }
  }
  return 'local'
}

/**
 * Assigns every request an id: reuses a well-formed `X-Request-Id` from a proxy,
 * otherwise mints one, and echoes it so a user can quote it in a bug report.
 */
export const requestContext: MiddlewareHandler<AppContext> = async (c, next) => {
  const incoming = c.req.header('X-Request-Id')
  const id = incoming && REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID()
  c.set('requestId', id)
  c.header('X-Request-Id', id)

  const started = Date.now()
  await next()

  const status = c.res?.status ?? 0
  const path = new URL(c.req.url).pathname
  // Static assets and HTML shells are not worth a line each; API traffic is.
  if (!path.startsWith('/api/')) return

  log(status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info', 'request', {
    requestId: id,
    instanceId: instanceId(c.env, c.req.url),
    appVersion: APP_VERSION,
    method: c.req.method,
    path,
    status,
    durationMs: Date.now() - started,
    userId: c.get('user')?.sub,
    rateLimited: status === 429 ? true : undefined,
  })
}

export type BindingStatus = 'ok' | 'missing' | 'error' | 'migration_required'

export interface HealthSnapshot {
  ok: boolean
  status: 'ok' | 'degraded' | 'setup_required'
  appVersion: string
  instanceId: string
  /** Schema version this build requires. */
  schemaVersion: number
  /** Version actually applied to D1, or null when it cannot be read. */
  appliedSchemaVersion: number | null
  checkedAt: string
  checks: {
    database: { status: BindingStatus }
    storage: { status: BindingStatus }
    assets: { status: BindingStatus }
  }
}

async function probeDatabase(db: D1Database | undefined): Promise<{ status: BindingStatus; applied: number | null }> {
  if (!db) return { status: 'missing', applied: null }
  try {
    const row = await db.prepare(`SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations`).first<{ version: number }>()
    const applied = Number(row?.version ?? 0)
    return { status: applied >= SCHEMA_VERSION ? 'ok' : 'migration_required', applied }
  } catch {
    return { status: 'error', applied: null }
  }
}

/** A `head` on a key that never exists proves the bucket answers without writing. */
async function probeStorage(files: R2Bucket | undefined): Promise<BindingStatus> {
  if (!files) return 'missing'
  try {
    await files.head('__healthcheck__')
    return 'ok'
  } catch {
    return 'error'
  }
}

/** Health is metadata only: no customer rows, counts or ids ever appear here. */
export async function healthSnapshot(c: Context<AppContext>): Promise<HealthSnapshot> {
  const database: { status: BindingStatus; applied: number | null } = await probeDatabase(c.env.DB)
  const storage: BindingStatus = await probeStorage(c.env.FILES)
  const assets: BindingStatus = c.env.ASSETS ? 'ok' : 'missing'
  const ok = database.status === 'ok' && storage === 'ok' && assets === 'ok'
  const setupRequired = database.status === 'missing' || storage === 'missing' || assets === 'missing'
  return {
    ok,
    status: ok ? 'ok' : setupRequired ? 'setup_required' : 'degraded',
    appVersion: APP_VERSION,
    instanceId: instanceId(c.env, c.req.url),
    schemaVersion: SCHEMA_VERSION,
    appliedSchemaVersion: database.applied,
    checkedAt: new Date().toISOString(),
    checks: { database: { status: database.status }, storage: { status: storage }, assets: { status: assets } },
  }
}

/** Default sink: the same structured line format as request logs. */
function consoleAdapter(env: Env): ErrorReportingAdapter {
  return {
    name: 'console',
    capture: (report) => {
      log(report.level === 'warn' ? 'warn' : 'error', 'error_report', {
        requestId: report.requestId,
        instanceId: instanceId(env),
        appVersion: APP_VERSION,
        source: report.source,
        route: report.route,
        message: report.message,
        stack: report.stack,
      })
    },
  }
}

/**
 * Optional provider hook: anything that accepts a JSON POST (Sentry tunnel,
 * Honeycomb, a Slack relay) can be pointed at by `ERROR_REPORT_WEBHOOK`.
 */
function webhookAdapter(env: Env): ErrorReportingAdapter | null {
  if (!env.ERROR_REPORT_WEBHOOK) return null
  return {
    name: 'webhook',
    capture: async (report) => {
      await fetch(env.ERROR_REPORT_WEBHOOK as string, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          ...report,
          message: report.message.slice(0, 500),
          stack: report.stack?.slice(0, 4000),
          instanceId: instanceId(env),
          appVersion: APP_VERSION,
          ts: new Date().toISOString(),
        }),
        signal: AbortSignal.timeout(3000),
      })
    },
  }
}

const responders = new WeakMap<Env, (report: ErrorReport) => Promise<void>>()

/** Reports through every configured adapter; never throws into the request. */
export function reportError(c: Context<AppContext>, report: ErrorReport, ctx?: ExecutionContext) {
  let reporter = responders.get(c.env)
  if (!reporter) {
    reporter = createErrorReporter([consoleAdapter(c.env), webhookAdapter(c.env)].filter((a): a is ErrorReportingAdapter => a !== null))
    responders.set(c.env, reporter)
  }
  const run = reporter({ requestId: c.get('requestId'), ...report }).catch(() => undefined)
  try {
    const execution = ctx ?? c.executionCtx
    execution.waitUntil(run)
  } catch {
    void run
  }
}
