/**
 * CSV in and out, without a dependency.
 *
 * RFC 4180 with the allowances real exports have: a BOM, CRLF line endings,
 * quoted cells containing commas, quotes or newlines, and ragged rows (padded,
 * never fatal). The same parser is used by the import route and its tests.
 */

export interface ParsedCsv {
  header: string[]
  rows: string[][]
  /** Rows that had more cells than the header; reported, not silently dropped. */
  ragged: number
}

export class CsvError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CsvError'
  }
}

/** Parses CSV text. Throws `CsvError` only when there is no usable header. */
export function parseCsv(text: string, { maxRows = 20_000 } = {}): ParsedCsv {
  const source = text.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let touching = false

  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"') {
        if (source[i + 1] === '"') {
          cell += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        cell += char
      }
      continue
    }
    if (char === '"') {
      quoted = true
      touching = true
      continue
    }
    if (char === ',') {
      row.push(cell)
      cell = ''
      touching = true
      continue
    }
    if (char === '\r') continue
    if (char === '\n') {
      row.push(cell)
      rows.push(row)
      if (rows.length > maxRows) throw new CsvError(`That file has more than ${maxRows} rows.`)
      row = []
      cell = ''
      touching = false
      continue
    }
    cell += char
    touching = true
  }
  if (touching || cell !== '' || row.length) {
    row.push(cell)
    rows.push(row)
  }

  const nonEmpty = rows.filter((cells) => cells.some((value) => value.trim() !== ''))
  if (!nonEmpty.length) throw new CsvError('That file is empty.')

  const header = nonEmpty[0].map((name) => name.trim())
  if (header.length < 1 || header.every((name) => !name)) throw new CsvError('The first row must name the columns.')
  if (header.some((name) => !name)) throw new CsvError('Every column needs a heading.')

  const body = nonEmpty.slice(1)
  let ragged = 0
  const padded = body.map((cells) => {
    if (cells.length > header.length) ragged++
    return header.map((_, index) => (cells[index] ?? '').trim())
  })

  return { header, rows: padded, ragged }
}

function escapeCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** Serialises rows to CSV with a UTF-8 BOM so Excel reads accents correctly. */
export function toCsv(header: string[], rows: (string | number | boolean | null | undefined)[][]): string {
  const lines = [header, ...rows].map((cells) => cells.map((cell) => escapeCell(cell === null || cell === undefined ? '' : String(cell))).join(','))
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** Maps a CSV header to known fields: exact match, then normalised match. */
export function guessMapping(header: string[], targets: string[]): Record<string, string> {
  const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
  const mapping: Record<string, string> = {}
  for (const column of header) {
    const exact = targets.find((target) => target.toLowerCase() === column.toLowerCase())
    const loose = exact ?? targets.find((target) => normalize(target) === normalize(column))
    if (loose) mapping[column] = loose
  }
  return mapping
}
