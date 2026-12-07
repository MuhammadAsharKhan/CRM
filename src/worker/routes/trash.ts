// Trash: soft delete, restore, permanent delete and the nightly purge.
//
// A delete now sets `deleted_at` instead of removing the row, so an accidental
// delete is reversible for 30 days. Every ordinary read filters
// `deleted_at IS NULL`; only this router looks at trashed rows.
//
// Permanent delete is the brand-new destructive path: workspace owner only, and
// only for a row that is already in the trash. Files are the one entity with
// bytes in R2, so a permanent file delete (or the purge) removes the object too.

import { Hono } from 'hono'

import { privateJson } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { fail } from '../http'
import { bumpR2Ops, r2Capacity } from '../limits'
import { forbidUnless } from '../permissions'

export type TrashEntity = 'contacts' | 'companies' | 'deals' | 'tasks' | 'activities' | 'files'

export const TRASH_ENTITIES: readonly TrashEntity[] = ['contacts', 'companies', 'deals', 'tasks', 'activities', 'files']

export function isTrashEntity(value: string): value is TrashEntity {
  return (TRASH_ENTITIES as readonly string[]).includes(value)
}

/** Days a trashed row survives before the nightly purge. */
export const TRASH_RETENTION_DAYS = 30
const RETENTION_MS = TRASH_RETENTION_DAYS * 86_400_000
/** Rows the nightly purge may remove per table, keeping the job inside D1's budget. */
const PURGE_BATCH = 500

/** Marks one row as deleted. Returns the timestamp, or null when it was already gone. */
export async function softDelete(db: D1Database, workspaceId: string, entity: TrashEntity, id: string, at = now()): Promise<number | null> {
  // Only `deleted_at` moves: not every record table has `updated_at`, and a soft
  // delete should not look like an edit to anything else.
  const result = await db
    .prepare(`UPDATE ${entity} SET deleted_at = ? WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`)
    .bind(at, workspaceId, id)
    .run()
  return Number(result.meta.changes) > 0 ? at : null
}

/** Clears `deleted_at`. Returns the restored timestamp, or null when nothing matched. */
export async function restoreRow(db: D1Database, workspaceId: string, entity: TrashEntity, id: string, at = now()): Promise<number | null> {
  void at
  const result = await db
    .prepare(`UPDATE ${entity} SET deleted_at = NULL WHERE workspace_id = ? AND id = ? AND deleted_at IS NOT NULL`)
    .bind(workspaceId, id)
    .run()
  return Number(result.meta.changes) > 0 ? now() : null
}

export const trash = new Hono<AppContext>()

/** The trash page: one grouped list per entity, newest first, capped. */
trash.get('/', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const [contacts, companies, deals, tasks, activities, files] = await db.batch([
    db
      .prepare(
        `SELECT id, (first_name || ' ' || last_name) AS label, deleted_at FROM contacts WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`,
      )
      .bind(workspaceId),
    db
      .prepare(`SELECT id, name AS label, deleted_at FROM companies WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`)
      .bind(workspaceId),
    db
      .prepare(`SELECT id, title AS label, deleted_at FROM deals WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`)
      .bind(workspaceId),
    db
      .prepare(`SELECT id, title AS label, deleted_at FROM tasks WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`)
      .bind(workspaceId),
    db
      .prepare(
        `SELECT id, substr(body, 1, 120) AS label, deleted_at FROM activities WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`,
      )
      .bind(workspaceId),
    db
      .prepare(`SELECT id, name AS label, deleted_at FROM files WHERE workspace_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`)
      .bind(workspaceId),
  ])
  const group = (result: D1Result<unknown>) =>
    (result.results as { id: string; label: string | null; deleted_at: number }[]).map((row) => ({
      id: row.id,
      label: row.label ?? 'Untitled',
      deletedAt: Number(row.deleted_at),
      purgesAt: Number(row.deleted_at) + RETENTION_MS,
    }))
  return privateJson(c, {
    retentionDays: TRASH_RETENTION_DAYS,
    items: {
      contacts: group(contacts),
      companies: group(companies),
      deals: group(deals),
      tasks: group(tasks),
      activities: group(activities),
      files: group(files),
    },
  })
})

trash.post('/:entity/:id/restore', async (c) => {
  const entity = c.req.param('entity')
  if (!isTrashEntity(entity)) return fail(c, 'not_found', 'Not found.', 404)
  const restored = await restoreRow(c.get('db'), c.get('workspace').id, entity, c.req.param('id'))
  if (restored === null) return fail(c, 'not_found', 'That row is not in the trash.', 404)
  return privateJson(c, { entity, id: c.req.param('id'), restoredAt: restored })
})

/**
 * Permanent delete. Owner only, and only for a row already in the trash — the
 * two conditions together mean the irreversible path is never one click from a
 * live record.
 */
export async function hardDelete(c: Parameters<typeof forbidUnless>[0], entity: TrashEntity, id: string) {
  const denied = forbidUnless(c, 'destructive')
  if (denied) return denied

  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const row = await db
    .prepare(`SELECT deleted_at FROM ${entity} WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, id)
    .first<{ deleted_at: number | null }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  if (row.deleted_at === null) {
    return fail(c, 'conflict', 'Move the record to the trash before deleting it permanently.', 409)
  }

  if (entity === 'files') {
    const capacity = await r2Capacity(c, db, { ops: 'r2_writes' })
    if (capacity) return capacity
    const file = await db.prepare(`SELECT key FROM files WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id).first<{ key: string }>()
    await db.prepare(`DELETE FROM files WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id).run()
    if (c.env.FILES && file?.key) {
      await c.env.FILES.delete(file.key)
      await bumpR2Ops(db, workspaceId, 'r2_writes')
    }
    return privateJson(c, { ok: true, entity, id })
  }

  if (entity === 'contacts' || entity === 'deals') {
    const column = entity === 'contacts' ? 'contact_id' : 'deal_id'
    const keys = await db.prepare(`SELECT key FROM files WHERE workspace_id = ? AND ${column} = ?`).bind(workspaceId, id).all<{ key: string }>()
    await db.batch([
      db.prepare(`DELETE FROM files WHERE workspace_id = ? AND ${column} = ?`).bind(workspaceId, id),
      db.prepare(`DELETE FROM activities WHERE workspace_id = ? AND ${column} = ?`).bind(workspaceId, id),
      db.prepare(`UPDATE tasks SET ${column} = NULL WHERE workspace_id = ? AND ${column} = ?`).bind(workspaceId, id),
      db.prepare(`DELETE FROM ${entity} WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id),
    ])
    if (c.env.FILES && keys.results.length) {
      await c.env.FILES.delete(keys.results.map((r) => r.key))
      await bumpR2Ops(db, workspaceId, 'r2_writes', keys.results.length)
    }
    return privateJson(c, { ok: true, entity, id })
  }

  await db.prepare(`DELETE FROM ${entity} WHERE workspace_id = ? AND id = ?`).bind(workspaceId, id).run()
  return privateJson(c, { ok: true, entity, id })
}

trash.delete('/:entity/:id', async (c) => {
  const entity = c.req.param('entity')
  if (!isTrashEntity(entity)) return fail(c, 'not_found', 'Not found.', 404)
  return hardDelete(c, entity, c.req.param('id'))
})

/**
 * Nightly purge: permanently removes rows deleted more than 30 days ago and the
 * R2 objects that belong to expired files. Bounded per run so a backlog drains
 * over several nights instead of spending the whole D1 write budget at once.
 */
export async function purgeTrash(env: { DB?: D1Database; FILES?: R2Bucket }, at = now()): Promise<{ files: number; rows: number; objects: number }> {
  if (!env.DB) return { files: 0, rows: 0, objects: 0 }
  const db = env.DB
  const cutoff = at - RETENTION_MS

  const expired = await db
    .prepare(`SELECT id, key, workspace_id FROM files WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT ?`)
    .bind(cutoff, PURGE_BATCH)
    .all<{ id: string; key: string; workspace_id: string }>()

  if (expired.results.length) {
    await db.batch(
      expired.results.map((row) =>
        db.prepare(`DELETE FROM files WHERE workspace_id = ? AND id = ?`).bind(row.workspace_id, row.id),
      ),
    )
    if (env.FILES) {
      await env.FILES.delete(expired.results.map((row) => row.key)).catch(() => undefined)
    }
    for (const row of expired.results) await bumpR2Ops(db, row.workspace_id, 'r2_writes', 1)
  }

  let rows = 0
  for (const entity of ['activities', 'tasks', 'deals', 'companies', 'contacts'] as const) {
    // Cascading entities (contacts, deals) already had their files and activities
    // purged above only when those rows were individually trashed; the row itself
    // is removed here and any orphaned children are removed in the same statement.
    if (entity === 'contacts' || entity === 'deals') {
      const column = entity === 'contacts' ? 'contact_id' : 'deal_id'
      await db.prepare(`DELETE FROM activities WHERE workspace_id IN (SELECT workspace_id FROM ${entity} WHERE deleted_at IS NOT NULL AND deleted_at < ?) AND ${column} IN (SELECT id FROM ${entity} WHERE deleted_at IS NOT NULL AND deleted_at < ?)`).bind(cutoff, cutoff).run()
    }
    const result = await db
      .prepare(`DELETE FROM ${entity} WHERE rowid IN (SELECT rowid FROM ${entity} WHERE deleted_at IS NOT NULL AND deleted_at < ? LIMIT ?)`)
      .bind(cutoff, PURGE_BATCH)
      .run()
    rows += Number(result.meta.changes ?? 0)
  }

  return { files: expired.results.length, rows, objects: expired.results.length }
}
