import { Hono } from 'hono'

import { fail } from '../http'
import { isImageMime, sniffMime } from '../file-type'
import { privateJson } from '../auth'
import { hasForeignLink } from '../assignment'
import { forbidRecord } from '../permissions'
import { id, mapFile, now } from '../db'
import type { AppContext } from '../env'

// Files live in R2 under <owner>/<random>; the row in D1 is the only way to
// reach a key, and every read checks the row's owner first.
export const files = new Hono<AppContext>()

const MAX_BYTES = 10 * 1024 * 1024

function requireBucket(bucket: R2Bucket | undefined) {
  if (!bucket) {
    throw Object.assign(new Error('No file storage is attached yet. Add R2 storage named FILES and redeploy.'), { status: 503 })
  }
  return bucket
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
  const owner = c.get('user').sub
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
    await hasForeignLink(c.get('db'), c.get('workspace').id, [
      { table: 'contacts', id: contactId },
      { table: 'deals', id: dealId },
      { table: 'companies', id: companyId },
    ])
  ) {
    return fail(c, 'cross_workspace_link', 'That contact, deal or company belongs to another workspace.', 400)
  }

  const fileId = id()
  const key = `${owner}/${fileId}`
  await bucket.put(key, file.stream(), { httpMetadata: { contentType: mime } })
  const t = now()
  await db.batch([
    db
      .prepare(
        `INSERT INTO files (id, owner_sub, workspace_id, key, name, size, mime, contact_id, deal_id, company_id, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(fileId, owner, c.get('workspace').id, key, file.name.slice(0, 200), file.size, mime, contactId, dealId, companyId, owner, t),
    db
      .prepare(
        `INSERT INTO activities (id, owner_sub, workspace_id, kind, body, contact_id, deal_id, company_id, actor_id, created_at)
         VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id(), owner, c.get('workspace').id, `Attached ${file.name.slice(0, 200)}`, contactId, dealId, companyId, owner, t),
  ])
  const row = await db.prepare(`SELECT * FROM files WHERE owner_sub = ? AND id = ?`).bind(owner, fileId).first()
  return privateJson(c, { file: mapFile(row as Record<string, unknown>) }, 201)
})

files.get('/:id', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const owner = c.get('user').sub
  const row = await c.get('db').prepare(`SELECT key, name, mime FROM files WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).first<{ key: string; name: string; mime: string }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const object = await bucket.get(row.key)
  if (!object) return fail(c, 'not_found', 'Not found.', 404)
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
  const bucket = requireBucket(c.env.FILES)
  const db = c.get('db')
  const owner = c.get('user').sub
  const row = await db
    .prepare(`SELECT key, uploaded_by FROM files WHERE owner_sub = ? AND id = ?`)
    .bind(owner, c.req.param('id'))
    .first<{ key: string; uploaded_by: string | null }>()
  if (!row) return fail(c, 'not_found', 'Not found.', 404)
  const denied = forbidRecord(c, 'delete', row)
  if (denied) return denied
  await db.prepare(`DELETE FROM files WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('id')).run()
  await bucket.delete(row.key)
  return privateJson(c, { ok: true })
})

// Contact avatars: one image per contact, replaced on upload.
files.put('/avatar/:contactId', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const db = c.get('db')
  const owner = c.get('user').sub
  const contactId = c.req.param('contactId')
  const contact = await db
    .prepare(`SELECT avatar_key, created_by, assignee_id FROM contacts WHERE owner_sub = ? AND id = ?`)
    .bind(owner, contactId)
    .first<{ avatar_key: string | null; created_by: string | null; assignee_id: string | null }>()
  if (!contact) return fail(c, 'not_found', 'Not found.', 404)
  const deniedEdit = forbidRecord(c, 'update', contact)
  if (deniedEdit) return deniedEdit
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) return fail(c, 'validation_error', 'Choose a PNG, JPEG, WebP or GIF image.', 400, { file: 'Required.' })
  const mime = await sniffMime(file)
  if (!isImageMime(mime)) return fail(c, 'validation_error', 'Choose a PNG, JPEG, WebP or GIF image.', 400, { file: 'Unsupported image type.' })
  if (file.size > 4 * 1024 * 1024) return fail(c, 'payload_too_large', 'Images are limited to 4 MB.', 413)
  const key = `${owner}/avatars/${contactId}/${crypto.randomUUID()}`
  await bucket.put(key, file.stream(), { httpMetadata: { contentType: mime } })
  await db.prepare(`UPDATE contacts SET avatar_key = ?, updated_at = ? WHERE owner_sub = ? AND id = ?`).bind(key, now(), owner, contactId).run()
  if (contact.avatar_key) await bucket.delete(contact.avatar_key)
  return privateJson(c, { avatarKey: key })
})

files.get('/avatar/:contactId', async (c) => {
  const bucket = requireBucket(c.env.FILES)
  const owner = c.get('user').sub
  const contact = await c.get('db').prepare(`SELECT avatar_key FROM contacts WHERE owner_sub = ? AND id = ?`).bind(owner, c.req.param('contactId')).first<{ avatar_key: string | null }>()
  if (!contact?.avatar_key) return fail(c, 'not_found', 'Not found.', 404)
  const object = await bucket.get(contact.avatar_key)
  if (!object) return fail(c, 'not_found', 'Not found.', 404)
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'image/jpeg',
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
