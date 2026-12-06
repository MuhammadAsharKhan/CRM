// Webhooks: a workspace can point an https endpoint at the events it cares
// about. Deliveries queue up and are drained by the 15-minute cron, so a slow or
// broken endpoint never slows a request down. Each attempt is claimed with a
// guarded UPDATE, which makes a retried cron run skip it rather than send twice.

import type { WebhookEvent } from '../shared/types'
import { WEBHOOK_EVENTS } from '../shared/types'
import { id, now } from './db'
import type { Env } from './env'

/** The first attempt plus three retries, then the delivery fails for good. */
const MAX_ATTEMPTS = 4
const RETRY_DELAYS = [60_000, 5 * 60_000, 30 * 60_000]
const DELIVERY_TIMEOUT_MS = 5000
const BATCH = 50

type DeliveryRow = {
  id: string
  attempts: number
  payload: string
  event: string
  url: string
  secret: string
}

/**
 * Why a URL cannot be used as a webhook target, or null when it is fine.
 *
 * Workers cannot resolve DNS, so the guard is lexical: https only, a public
 * hostname with a dot, and no private, loopback, link-local or metadata address.
 * That blocks the obvious SSRF probes; the platform's own egress rules are the
 * second layer.
 */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'Enter a full URL, e.g. https://example.com/hooks/crm.'
  }
  if (url.protocol !== 'https:') return 'Webhooks must use https.'
  if (url.username || url.password) return 'Remove the credentials from the URL.'

  const host = url.hostname.toLowerCase()
  // Every IPv6 form (bracketed or not) is refused: ::1 and fc00::/7 can only be
  // reachable on a private network, and nothing legitimate needs a literal IP.
  if (host.startsWith('[') || host.includes(':')) return 'Use a hostname, not a raw IPv6 address.'
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
    return 'That host is not reachable from the public internet.'
  }
  if (!host.includes('.')) return 'Use a public hostname.'

  // Short, hex and octal spellings of an address (127.1, 0x7f.0.0.1, 2130706433)
  // resolve to loopback without ever looking like a dotted quad. A real hostname
  // always has at least one label that is not numeric.
  const numericLabels = host.split('.').every((label) => /^(?:0x[0-9a-f]+|[0-9]+)$/i.test(label))
  if (numericLabels) {
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
    if (!v4) return 'Use a public hostname, not a numeric address.'
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])]
    const privateRange =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 0 || b === 168)) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    if (privateRange) return 'Private addresses cannot receive webhooks.'
  }
  return null
}

export function isWebhookEvent(value: string): value is WebhookEvent {
  return (WEBHOOK_EVENTS as readonly string[]).includes(value)
}

/**
 * Queues one delivery per active webhook subscribed to `event`. Returns how many
 * were queued; the cron does the actual POSTing.
 */
export async function enqueueWebhooks(
  db: D1Database,
  workspaceId: string,
  event: WebhookEvent,
  /** The exact JSON body that will be signed and POSTed. */
  body: string,
  at = now(),
): Promise<number> {
  const hooks = await db
    .prepare(`SELECT id, events FROM webhooks WHERE workspace_id = ? AND active = 1`)
    .bind(workspaceId)
    .all<{ id: string; events: string }>()

  const matches: string[] = []
  for (const hook of hooks.results) {
    let events: unknown = []
    try {
      events = JSON.parse(hook.events)
    } catch {
      continue
    }
    if (Array.isArray(events) && events.includes(event)) matches.push(hook.id)
  }
  if (!matches.length) return 0

  await db.batch(
    matches.map((webhookId) =>
      db
        .prepare(
          `INSERT INTO webhook_deliveries
             (id, workspace_id, webhook_id, event, payload, attempts, next_attempt_at, status, last_error, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, ?, 'pending', NULL, ?, ?)`,
        )
        .bind(id(), workspaceId, webhookId, event, body, at, at, at),
    ),
  )
  return matches.length
}

/** Hex HMAC-SHA256 of the exact body, sent as `X-CRM-Signature: sha256=<hex>`. */
async function sign(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function post(url: string, body: string, secret: string): Promise<string | null> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), DELIVERY_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'user-agent': 'CRM-Webhooks/1',
        'x-crm-signature': `sha256=${await sign(secret, body)}`,
      },
      body,
      signal: controller.signal,
    })
    return response.ok ? null : `The endpoint answered ${response.status}.`
  } catch {
    return 'The endpoint could not be reached.'
  } finally {
    clearTimeout(timer)
  }
}

/** Sends every due delivery and reschedules the failures with backoff. */
export async function processWebhookDeliveries(env: Env, at = Date.now()): Promise<{ delivered: number; failed: number }> {
  if (!env.DB) return { delivered: 0, failed: 0 }
  const db = env.DB

  const due = await db
    .prepare(
      `SELECT d.id, d.attempts, d.payload, d.event, w.url, w.secret
       FROM webhook_deliveries d JOIN webhooks w ON w.id = d.webhook_id AND w.workspace_id = d.workspace_id
       WHERE d.status = 'pending' AND d.next_attempt_at <= ?
       ORDER BY d.next_attempt_at ASC LIMIT ?`,
    )
    .bind(at, BATCH)
    .all<DeliveryRow>()

  let delivered = 0
  let failed = 0
  for (const row of due.results) {
    // Claim the attempt first: two cron runs cannot both send it. The cron is the
    // one cross-tenant worker: the claim and the result writes below are keyed by
    // the delivery id selected above, whose workspace was already joined in.
    // tenant-global: cron delivery status, guarded by id + status + attempts.
    const claim = await db
      .prepare(`UPDATE webhook_deliveries SET attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending' AND attempts = ?`)
      .bind(at, row.id, row.attempts)
      .run()
    if (!claim.meta.changes) continue

    const attempt = Number(row.attempts) + 1
    const error = await post(row.url, row.payload, row.secret)

    if (!error) {
      delivered++
      // tenant-global: status write for the delivery claimed above.
      await db.prepare(`UPDATE webhook_deliveries SET status = 'delivered', last_error = NULL, updated_at = ? WHERE id = ?`).bind(at, row.id).run()
      continue
    }

    if (attempt >= MAX_ATTEMPTS) {
      failed++
      // tenant-global: final failure write for the claimed delivery.
      await db.prepare(`UPDATE webhook_deliveries SET status = 'failed', last_error = ?, updated_at = ? WHERE id = ?`).bind(error, at, row.id).run()
    } else {
      const delay = RETRY_DELAYS[attempt - 1] ?? RETRY_DELAYS[RETRY_DELAYS.length - 1]
      // tenant-global: retry schedule for the claimed delivery.
      await db
        .prepare(`UPDATE webhook_deliveries SET next_attempt_at = ?, last_error = ?, updated_at = ? WHERE id = ?`)
        .bind(at + delay, error, at, row.id)
        .run()
    }
  }

  if (due.results.length) console.log(JSON.stringify({ event: 'cron', job: 'webhooks', delivered, failed }))
  return { delivered, failed }
}
