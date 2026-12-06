import { Hono, type Context } from 'hono'

import { privateJson } from '../auth'
import { id, mapShareLink, now } from '../db'
import type { AppContext } from '../env'
import { fail, readJson } from '../http'
import { forbidUnless } from '../permissions'
import { hashShareToken, newShareToken, renderSharePage, sharePayload } from '../share'
import type { ShareEntityType } from '../../shared/types'
import { parseShareLink } from '../../shared/schemas'

const DAY_MS = 86_400_000

/** A share link is valid only while it is neither revoked nor expired. */
async function liveShare(c: Context<AppContext>, token: string) {
  if (!token || token.length > 200) return null
  const db = c.get('db')
  const row = await db
    .prepare(
      `SELECT id, workspace_id, entity_type, entity_id, expires_at
       FROM share_links WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?`,
    )
    .bind(await hashShareToken(token), now())
    .first<{ id: string; workspace_id: string; entity_type: ShareEntityType; entity_id: string; expires_at: number }>()
  if (!row) return null
  const payload = await sharePayload(db, row.workspace_id, row.entity_type, row.entity_id)
  if (!payload) return null
  return { ...payload, expiresAt: Number(row.expires_at) }
}

/** Public JSON. No token, no cookie, no workspace id: the hash is the key. */
export const publicShare = new Hono<AppContext>()

publicShare.get('/:token', async (c) => {
  const payload = await liveShare(c, c.req.param('token') ?? '')
  if (!payload) return fail(c, 'not_found', 'This link is no longer available.', 404)
  return privateJson(c, payload)
})

/** Public HTML page, so a link can be opened in any browser without the app. */
export const sharePage = async (c: Context<AppContext>) => {
  const payload = await liveShare(c, c.req.param('token') ?? '')
  c.header('Cache-Control', 'no-store')
  if (!payload) {
    c.header('content-type', 'text/html; charset=utf-8')
    return c.body('<!doctype html><meta charset="utf-8" /><title>Link unavailable</title><p style="font-family:system-ui;padding:40px">This link is no longer available.</p>', 404)
  }
  c.header('content-type', 'text/html; charset=utf-8')
  c.header('x-robots-tag', 'noindex, nofollow')
  return c.body(renderSharePage(payload))
}

export const shareLinks = new Hono<AppContext>()

const LIST_SELECT = `
  SELECT s.*,
    CASE s.entity_type
      WHEN 'deal' THEN (SELECT d.title FROM deals d WHERE d.id = s.entity_id AND d.workspace_id = s.workspace_id)
      ELSE (SELECT co.name FROM companies co WHERE co.id = s.entity_id AND co.workspace_id = s.workspace_id)
    END AS entity_label
  FROM share_links s
`

shareLinks.get('/', async (c) => {
  const rows = await c
    .get('db')
    .prepare(`${LIST_SELECT} WHERE s.workspace_id = ? ORDER BY s.created_at DESC LIMIT 100`)
    .bind(c.get('workspace').id)
    .all()
  return privateJson(c, { items: (rows.results as Record<string, unknown>[]).map(mapShareLink) })
})

shareLinks.post('/', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseShareLink(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  const { entityType, entityId, ttlDays } = parsed.value

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const table = entityType === 'deal' ? 'deals' : 'companies'
  const entity = await db.prepare(`SELECT id FROM ${table} WHERE workspace_id = ? AND id = ?`).bind(workspaceId, entityId).first<{ id: string }>()
  if (!entity) return fail(c, 'not_found', 'Not found.', 404)

  const token = newShareToken()
  const t = now()
  const linkId = id()
  await db
    .prepare(
      `INSERT INTO share_links (id, workspace_id, entity_type, entity_id, token_hash, expires_at, created_by, revoked_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    )
    .bind(linkId, workspaceId, entityType, entityId, await hashShareToken(token), t + ttlDays * DAY_MS, c.get('identity').userId, t)
    .run()

  const row = await db.prepare(`${LIST_SELECT} WHERE s.workspace_id = ? AND s.id = ?`).bind(workspaceId, linkId).first()
  return privateJson(c, { link: { ...mapShareLink(row as Record<string, unknown>), token }, url: `/s/${token}` }, 201)
})

/** Revoking keeps the row (and its audit trail); the token simply stops working. */
shareLinks.delete('/:id', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  await c
    .get('db')
    .prepare(`UPDATE share_links SET revoked_at = ? WHERE workspace_id = ? AND id = ? AND revoked_at IS NULL`)
    .bind(now(), c.get('workspace').id, c.req.param('id'))
    .run()
  return privateJson(c, { ok: true })
})
