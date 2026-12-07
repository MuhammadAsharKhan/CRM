import assert from 'node:assert/strict'
import { after, test } from 'node:test'

import { BASE, api, cleanup, createContact, currentAuthHeaders, pngBytes, textBytes, track, upload } from './support.mjs'

after(cleanup)

// Downloads go through raw fetch, because they return bytes rather than JSON —
// so the ID token has to be attached by hand, exactly as a browser would.
async function download(fileId, query = '') {
  return fetch(`${BASE}/api/files/${fileId}${query}`, { headers: currentAuthHeaders() })
}

test('a real PNG is stored as an image and may render inline', async () => {
  const contactId = await createContact()
  const result = await upload('/files', { bytes: pngBytes(), name: 'pixel.png', type: 'image/png', fields: { contactId } })
  assert.equal(result.status, 201)
  assert.equal(result.body.file.mime, 'image/png')
  track('files', result.body.file.id)

  const inline = await download(result.body.file.id)
  assert.equal(inline.status, 200)
  assert.equal(inline.headers.get('content-type'), 'image/png')
  assert.match(inline.headers.get('content-disposition') ?? '', /^inline/)
  assert.equal(inline.headers.get('x-content-type-options'), 'nosniff')

  const forced = await download(result.body.file.id, '?download')
  assert.match(forced.headers.get('content-disposition') ?? '', /^attachment/)
})

test('a file claiming to be an image but carrying text is refused', async () => {
  const contactId = await createContact()
  const result = await upload('/files', {
    bytes: textBytes('<html><script>alert(1)</script></html>'),
    name: 'evil.png',
    type: 'image/png',
    fields: { contactId },
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'validation_error')
  assert.ok(result.body.fields.file)
})

test('a mislabelled CSV is stored with its sniffed type and forced to download', async () => {
  const contactId = await createContact()
  const result = await upload('/files', { bytes: textBytes('name,amount\nacme,10\n'), name: 'rows.csv', type: 'text/plain', fields: { contactId } })
  assert.equal(result.status, 201)
  assert.equal(result.body.file.mime, 'text/csv')
  track('files', result.body.file.id)

  const response = await download(result.body.file.id)
  assert.match(response.headers.get('content-disposition') ?? '', /^attachment/)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
})

test('an SVG is refused whether it is labelled as one or disguised as an image', async () => {
  const contactId = await createContact()
  const svg = textBytes('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')

  for (const [label, type] of [
    ['image/svg+xml', 'image/svg+xml'],
    ['a PNG claim', 'image/png'],
    ['silent', 'application/octet-stream'],
  ]) {
    const result = await upload('/files', { bytes: svg, name: 'logo.svg', type, fields: { contactId } })
    assert.equal(result.status, 400, `${label} should be refused`)
    assert.equal(result.body.error, 'validation_error')
    assert.ok(result.body.fields.file)
  }
})

test('a hostile filename is sanitised before it is stored or sent back', async () => {
  const contactId = await createContact()
  const result = await upload('/files', {
    bytes: pngBytes(),
    name: '../../evil/"quoted"\r\nX-Injected: yes.png',
    type: 'image/png',
    fields: { contactId },
  })
  assert.equal(result.status, 201, JSON.stringify(result.body))
  track('files', result.body.file.id)

  const stored = result.body.file.name
  assert.doesNotMatch(stored, /[\\/]/, 'no path separators')
  assert.doesNotMatch(stored, /["\r\n]/, 'no quotes or newlines to break a header')
  assert.ok(stored.endsWith('.png'), 'the extension is kept')

  const response = await download(result.body.file.id)
  const disposition = response.headers.get('content-disposition') ?? ''
  assert.match(disposition, /^inline;/)
  assert.doesNotMatch(disposition, /[\r\n]/, 'the header cannot be split')
})

test('an unsupported type is refused', async () => {
  const contactId = await createContact()
  const result = await upload('/files', {
    bytes: Uint8Array.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08]),
    name: 'blob.bin',
    type: 'application/octet-stream',
    fields: { contactId },
  })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'validation_error')
})

test('a file must be attached to something', async () => {
  const result = await upload('/files', { bytes: pngBytes(), name: 'pixel.png', type: 'image/png' })
  assert.equal(result.status, 400)
  assert.equal(result.body.error, 'validation_error')
})

test('the 10 MB limit is enforced server-side', async () => {
  const contactId = await createContact()
  const oversized = new Uint8Array(10 * 1024 * 1024 + 1)
  oversized.set([0x89, 0x50, 0x4e, 0x47])
  const result = await upload('/files', { bytes: oversized, name: 'huge.png', type: 'image/png', fields: { contactId } })
  assert.equal(result.status, 413)
  assert.equal(result.body.error, 'payload_too_large')
})

test('avatars accept images only and replace the previous one', async () => {
  const contactId = await createContact()
  const rejected = await upload(`/files/avatar/${contactId}`, { bytes: textBytes('not an image'), name: 'a.gif', type: 'image/gif' }, 'PUT')
  assert.equal(rejected.status, 400)

  const first = await upload(`/files/avatar/${contactId}`, { bytes: pngBytes(), name: 'a.png', type: 'image/png' }, 'PUT')
  assert.equal(first.status, 200)
  const second = await upload(`/files/avatar/${contactId}`, { bytes: pngBytes(), name: 'b.png', type: 'image/png' }, 'PUT')
  assert.equal(second.status, 200)
  assert.notEqual(first.body.avatarKey, second.body.avatarKey)

  const contact = await api(`/contacts/${contactId}`)
  assert.equal(contact.body.contact.avatarKey, second.body.avatarKey)
})

test('a deleted file is gone', async () => {
  const contactId = await createContact()
  const result = await upload('/files', { bytes: pngBytes(), name: 'temp.png', type: 'image/png', fields: { contactId } })
  const fileId = result.body.file.id

  assert.equal((await api(`/files/${fileId}`, { method: 'DELETE' })).status, 200)
  assert.equal((await download(fileId)).status, 404)
  assert.equal((await api(`/files/${fileId}`, { method: 'DELETE' })).status, 404)
})
