import { Hono, type Context } from 'hono'

import { fail } from '../http'
import { isImageMime, sniffMime } from '../file-type'
import { privateJson } from '../auth'
import { hasForeignLink } from '../assignment'
import { forbidRecord } from '../permissions'
import { id, mapFile, now } from '../db'
import type { AppContext } from '../env'
import { bumpR2Ops, bumpUsage, FREE_LIMITS, formatBytes, planLimit, r2Capacity, storageBytes } from '../limits'
import { hardDelete, softDelete } from './trash'

// Files live in R2 under <workspace>/<random>; the row in D1 is the only way to
// reach a key, and every read first resolves the row inside the caller's
// workspace, so a key can never be reached from another tenant.
export const files = new Hono<AppContext>()

const MAX_BYTES = FREE_LIMITS.fileBytes

function requireBucket(bucket: R2Bucket | undefined) {
  if (!bucket) {
    throw Object.assign(new Error('No file storage is attached yet. Add R2 storage named FILES and redeploy.'), { status: 503 })
  }
  return bucket
}

/**
 * A display name that is safe to store, log and put in a Content-Disposition
 * header: no path separators, control characters or header-breaking bytes. The
 * original name is not preserved anywhere else, so this is the only version.
 */
export function safeFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
  return (cleaned || 'file').slice(0, 200)
}

/** The 500 MB refusal, worded once for both upload paths. */
function storageLimit(c: Context<AppContext>, used: number) {
  return planLimit(c, {
    metric: 'r2_bytes',
    limit: FREE_LIMITS.storageBytes,
    used,
    message: `This workspace is at its ${formatBytes(FREE_LIMITS.storageBytes)} free-plan file storage (${formatBytes(used)} used). Delete a file to upload another.`,
  })
}

files.onError((error, c) => {
  const status = (error as { status?: number }).status
  if (status === 503) return fail(c, 'storage_missing', error.message, 503)
  console.error(error)
  return fail(c, 'internal_error', 'Something went wrong.', 500)
})

files.post('/', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const db = c.get('db')
  const userId = c.get('identity').userId
  const workspaceId = c.get('workspace').id
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) return fail(c, 'validation_error', 'Choose a file.', 400, { file: 'Required.' })
  if (file.size > MAX_BYTES) return fail(c, 'payload_too_large', 'Files are limited to 10 MB.', 413)
  // The stored type is detected from the bytes, never taken from the browser.
  const mime = await sniffMime(file)
  if (!mime) return fail(c, 'validation_error', 'That file type is not allowed.', 400, { file: 'Unsupported file type.' })
  // A file that claims to be an image but is not one is refused outright.
  if (file.type.startsWith('image/') && !isImageMime(mime)) {
    return fail(c, 'validation_error', 'That file is not the image it claims to be.', 400, { file: 'Unsupported image type.' })
  }
  const contactId = String(form.get('contactId') ?? '') || null
  const dealId = String(form.get('dealId') ?? '') || null
  const companyId = String(form.get('companyId') ?? '') || null
  if (!contactId && !dealId && !companyId) return fail(c, 'validation_error', 'Attach the file to a contact, deal or company.', 400)
  if (
    await hasForeignLink(c.get('db'), workspaceId, [
      { table: 'contacts', id: contactId },
      { table: 'deals', id: dealId },
      { table: 'companies', id: companyId },
    ])
  ) {
    return fail(c, 'cross_workspace_link', 'That contact, deal or company belongs to another workspace.', 400)
  }

  // The workspace's 500 MB is checked after the per-file rule, so the message
  // names whichever limit was actually hit.
  const used = await storageBytes(db, workspaceId)
  if (used + file.size > FREE_LIMITS.storageBytes) return storageLimit(c, used)
  // The deployment's own R2 allowance is checked after the workspace's, so the
  // message names whichever ceiling was actually reached.
  const capacity = await r2Capacity(c, db, { bytes: file.size, ops: 'r2_writes' })
  if (capacity) return capacity

  const fileId = id()
  const storedName = safeFileName(file.name)
  const key = `${workspaceId}/${fileId}`
  await bucket.put(key, file.stream(), { httpMetadata: { contentType: mime } })
  const t = now()
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO files (id, workspace_id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(fileId, workspaceId, key, storedName, file.size, mime, contactId, dealId, companyId, userId, t),
      db
        .prepare(
          `INSERT INTO activities (id, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
           VALUES (?, ?, 'file', ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id(), workspaceId, `Attached ${storedName}`, contactId, dealId, companyId, userId, t),
    ])
  } catch (error) {
    // The row that would reach these bytes was never written, so the object must
    // not stay: an orphan would take up the workspace's and the deployment's
    // storage allowance for a file nobody can see or delete.
    await bucket.delete(key).catch(() => undefined)
    throw error
  }
  await bumpUsage(db, workspaceId, { r2_bytes: file.size })
  await bumpR2Ops(db, workspaceId, 'r2_writes')
  const row = await db.prepare(`SELECT * FROM files WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`).bind(workspaceId, fileId).first()
  return privateJson(c, { file: mapFile(row as Record<string, unknown>) }, 201)
})

files.get('/:id', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const workspaceId = c.get('workspace').id
  const db = c.get('db')
  const row = await db.prepare(`SELECT key, name, mime FROM files WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`).bind(workspaceId, c.req.param('id')).first<{ key: string; name: string; mime: string }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const capacity = await r2Capacity(c, db, { ops: 'r2_reads' })
  if (capacity) return capacity
  const object = await bucket.get(row.key)
  if (!object) return fail(c, 'not_found', 'Not found.', 404)
  await bumpR2Ops(db, workspaceId, 'r2_reads')
  // Only images may render inline; everything else is forced to download.
  const disposition = c.req.query('download') !== undefined || !row.mime.startsWith('image/') ? 'attachment' : 'inline'
  return new Response(object.body, {
    headers: {
      'Content-Type': row.mime,
      'Content-Length': String(object.size),
      'Content-Disposition': `${disposition}; filename*=UTF-8''${encodeURIComponent(row.name)}`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

files.delete('/:id', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const row = await db
    .prepare(`SELECT key, uploaded_by FROM files WHERE workspace_id = ? AND id = ? AND deleted_at IS NULL`)
    .bind(workspaceId, c.req.param('id'))
    .first<{ key: string; uploaded_by: string | null }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const denied = forbidRecord(c, 'delete', row)
  if (denied) return denied
  // Soft delete keeps the R2 object so a restore is instant; the object is only
  // removed by a permanent delete from the trash or by the 30-day purge.
  if (c.req.query('hard') === 'true') return hardDelete(c, 'files', c.req.param('id'))
  const deletedAt = await softDelete(db, workspaceId, 'files', c.req.param('id'))
  // Deleting twice is the same outcome, so a missing row is still 200.
  return privateJson(c, { ok: true, deletedAt })
})

// Contact avatars: one image per contact, replaced on upload.
files.put('/avatar/:contactId', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const contactId = c.req.param('contactId')
  const contact = await db
    .prepare(`SELECT avatar_key, avatar_bytes, created_by, assignee_id FROM contacts WHERE workspace_id = ? AND id = ?`)
    .bind(workspaceId, contactId)
    .first<{ avatar_key: string | null; avatar_bytes: number; created_by: string | null; assignee_id: string | null }>()
  if (!contact) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', contact)
  if (deniedEdit) return deniedEdit
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) return fail(c, 'validation_error', 'Choose a PNG, JPEG, WebP or GIF image.', 400, { file: 'Required.' })
  const mime = await sniffMime(file)
  if (!isImageMime(mime)) return fail(c, 'validation_error', 'Choose a PNG, JPEG, WebP or GIF image.', 400, { file: 'Unsupported image type.' })
  if (file.size > FREE_LIMITS.avatarBytes) return fail(c, 'payload_too_large', 'Images are limited to 4 MB.', 413)
  // Replacing an avatar frees the old one, so only the difference is charged.
  const used = (await storageBytes(db, workspaceId)) - Number(contact.avatar_bytes ?? 0)
  if (used + file.size > FREE_LIMITS.storageBytes) return storageLimit(c, used)
  const capacity = await r2Capacity(c, db, { bytes: file.size, ops: 'r2_writes' })
  if (capacity) return capacity
  const key = `${workspaceId}/avatars/${contactId}/${crypto.randomUUID()}`
  await bucket.put(key, file.stream(), { httpMetadata: { contentType: mime } })
  // Replacing writes one object and deletes another: two Class A operations.
  await bumpR2Ops(db, workspaceId, 'r2_writes', contact.avatar_key ? 2 : 1)
  try {
    await db
      .prepare(`UPDATE contacts SET avatar_key = ?, avatar_bytes = ?, updated_at = ? WHERE workspace_id = ? AND id = ?`)
      .bind(key, file.size, now(), workspaceId, contactId)
      .run()
  } catch (error) {
    // No contact points at the new object, so it must not be charged to storage.
    await bucket.delete(key).catch(() => undefined)
    throw error
  }
  // The replacement is already saved; a failed cleanup of the old object must not
  // turn that success into an error the caller would retry.
  if (contact.avatar_key) await bucket.delete(contact.avatar_key).catch(() => undefined)
  return privateJson(c, { avatarKey: key })
})

files.get('/avatar/:contactId', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const workspaceId = c.get('workspace').id
  const db = c.get('db')
  const contact = await db.prepare(`SELECT avatar_key FROM contacts WHERE workspace_id = ? AND id = ?`).bind(workspaceId, c.req.param('contactId')).first<{ avatar_key: string | null }>()
  if (!contact?.avatar_key) return fail(c, 'not_found', 'Not found.', 404)
  const capacity = await r2Capacity(c, db, { ops: 'r2_reads' })
  if (capacity) return capacity
  const object = await bucket.get(contact.avatar_key)
  if (!object) return fail(c, 'not_found', 'Not found.', 404)
  await bumpR2Ops(db, workspaceId, 'r2_reads')
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'image/jpeg',
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
