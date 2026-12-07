/**
 * Content sniffing for uploads. The browser-supplied `File.type` is only a hint:
 * it comes from the client and can be anything, so the stored MIME type is the
 * one detected from the bytes here.
 */
export type SniffedMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/gif'
  | 'image/webp'
  | 'application/pdf'
  | 'application/zip'
  | 'text/plain'
  | 'text/csv'

const IMAGES: SniffedMime[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp']

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  signature.every((value, index) => bytes[offset + index] === value)

const ascii = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.slice(offset, offset + length))

/** True for bytes that look like UTF-8 text (no NULs, few control characters). */
function looksLikeText(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false
  let control = 0
  for (const byte of bytes) {
    if (byte === 0) return false
    if (byte < 9 || (byte > 13 && byte < 32)) control++
  }
  return control / bytes.length < 0.02
}

/** Reads the first 512 bytes and returns the detected type, or null. */
export async function sniffMime(file: File): Promise<SniffedMime | null> {
  const head = new Uint8Array(await file.slice(0, 512).arrayBuffer())
  if (head.length === 0) return null

  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (ascii(head, 0, 6) === 'GIF87a' || ascii(head, 0, 6) === 'GIF89a') return 'image/gif'
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 4) === 'WEBP') return 'image/webp'
  if (ascii(head, 0, 5) === '%PDF-') return 'application/pdf'
  if (startsWith(head, [0x50, 0x4b, 0x03, 0x04]) || startsWith(head, [0x50, 0x4b, 0x05, 0x06])) return 'application/zip'

  // SVG is markup, not a picture: served inline it would be a script host on our
  // own origin. The bytes are refused here so no upload path can store one.
  const asciiHead = ascii(head, 0, Math.min(head.length, 512)).toLowerCase()
  if (asciiHead.includes('<svg') || asciiHead.includes('<?xml')) return null

  if (looksLikeText(head)) {
    const text = asciiHead
    return text.includes(';') || text.includes('\t') || text.includes('\n') ? 'text/csv' : 'text/plain'
  }
  return null
}

export const isImageMime = (mime: SniffedMime | null): mime is 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' =>
  Boolean(mime && IMAGES.includes(mime))
