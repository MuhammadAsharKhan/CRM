import type { Context } from 'hono'

import type { ErrorCode, FieldErrors } from '../shared/errors'
import type { AppContext } from './env'

type Status = 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 500 | 503

/** The single failure path: `{ error: code, message, fields? }`, never cached. */
export function fail(c: Context<AppContext>, error: ErrorCode, message: string, status: Status, fields?: FieldErrors) {
  c.header('Cache-Control', 'private, no-store')
  return c.json({ error, message, ...(fields ? { fields } : {}) }, status as never)
}

/** Parses a JSON body, turning malformed input into a 400 instead of a 500. */
export async function readJson(c: Context<AppContext>): Promise<{ ok: true; body: unknown } | { ok: false }> {
  try {
    return { ok: true, body: await c.req.json() }
  } catch {
    return { ok: false }
  }
}

const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000

export type HandlerResult = { status: number; body: unknown }

/**
 * Runs a retryable POST at most once per `Idempotency-Key`.
 *
 * The key is claimed with an INSERT before the handler runs, so two concurrent
 * retries cannot both create a record: the loser sees the claim row (status 0)
 * and gets 409 `idempotency_conflict` instead of a duplicate. The key is scoped
 * to the resolved workspace, so one tenant's key can never replay another's.
 */
export async function idempotent(
  c: Context<AppContext>,
  scope: string,
  run: () => Promise<HandlerResult>,
): Promise<HandlerResult & { replayed: boolean }> {
  const key = c.req.header('Idempotency-Key')
  if (!key) return { ...(await run()), replayed: false }
  if (!IDEMPOTENCY_KEY.test(key)) {
    return {
      status: 400,
      replayed: false,
      body: {
        error: 'validation_error',
        message: 'Idempotency-Key must be 8–128 characters of letters, digits, dot, colon, dash or underscore.',
        fields: { 'Idempotency-Key': 'Invalid.' },
      },
    }
  }

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const userId = c.get('identity').userId
  const now = Date.now()

  const claim = await db
    .prepare(
      `INSERT OR IGNORE INTO idempotency_keys (workspace_id, user_id, key, method, path, status, body, created_at)
       VALUES (?, ?, ?, ?, ?, 0, '', ?)`,
    )
    .bind(workspaceId, userId, key, c.req.method, scope, now)
    .run()

  if (!claim.meta.changes) {
    const row = await db
      .prepare(`SELECT status, body FROM idempotency_keys WHERE workspace_id = ? AND key = ?`)
      .bind(workspaceId, key)
      .first<{ status: number; body: string }>()
    if (row && Number(row.status) !== 0) {
      return { status: Number(row.status), body: JSON.parse(row.body) as unknown, replayed: true }
    }
    return {
      status: 409,
      replayed: false,
      body: {
        error: 'idempotency_conflict',
        message: 'A request with this Idempotency-Key is still in flight. Retry once it finishes.',
      },
    }
  }

  let result: HandlerResult
  try {
    result = await run()
  } catch (error) {
    // A failed attempt must not poison the key: release it so a retry can run.
    await db.prepare(`DELETE FROM idempotency_keys WHERE workspace_id = ? AND key = ?`).bind(workspaceId, key).run()
    throw error
  }

  if (result.status >= 400) {
    await db.prepare(`DELETE FROM idempotency_keys WHERE workspace_id = ? AND key = ?`).bind(workspaceId, key).run()
    return { ...result, replayed: false }
  }

  await db
    .prepare(`UPDATE idempotency_keys SET status = ?, body = ? WHERE workspace_id = ? AND key = ?`)
    .bind(result.status, JSON.stringify(result.body), workspaceId, key)
    .run()
  // Best-effort expiry of old keys; the index makes this cheap.
  await db.prepare(`DELETE FROM idempotency_keys WHERE workspace_id = ? AND created_at < ?`).bind(workspaceId, now - IDEMPOTENCY_TTL_MS).run()

  return { ...result, replayed: false }
}
