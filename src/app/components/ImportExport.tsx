import { Download, Loader2, Upload } from 'lucide-react'
import { useRef, useState } from 'react'

import { api, exportCsv, useApiMutation, useInvalidate } from '../lib/api'
import { Button, Dialog, Select, useToast } from './ui'

/**
 * Import wizard: upload → map columns → preview → commit. The file is posted
 * twice (preview, then commit with the mapping), so nothing half-imported is
 * kept on the server between steps.
 */

type Entity = 'contacts' | 'companies' | 'deals'

interface Preview {
  columns: string[]
  mapping: Record<string, string>
  targets: { key: string; label: string }[]
  rows: Record<string, string>[]
  total: number
  ragged: number
}

interface CommitResult {
  created: number
  skipped: number
  errors: { row: number; message: string }[]
  total: number
}

const ENTITY_NOUN: Record<Entity, string> = { contacts: 'contacts', companies: 'companies', deals: 'deals' }

export function ExportButton({ entity }: { entity: Entity }) {
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  async function download() {
    setBusy(true)
    try {
      const blob = await exportCsv(entity)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `${entity}-${new Date().toISOString().slice(0, 10)}.csv`
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The export failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Button onClick={() => void download()} loading={busy}>
      <Download />
      Export
    </Button>
  )
}

export function ImportDialog({
  entity,
  open,
  onClose,
}: {
  entity: Entity
  open: boolean
  onClose: () => void
}) {
  const toast = useToast()
  const invalidate = useInvalidate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [mapping, setMapping] = useState<Record<string, string>>({})
  const [result, setResult] = useState<CommitResult | null>(null)
  const upload = useApiMutation(
    (payload: { file: File; mapping?: Record<string, string>; commit: boolean }) => {
      const form = new FormData()
      form.set('file', payload.file)
      if (payload.mapping) form.set('mapping', JSON.stringify(payload.mapping))
      if (payload.commit) form.set('commit', '1')
      return api<Preview & CommitResult>(`/import/${entity}`, { method: 'POST', body: form })
    },
    ['contacts', 'companies', 'deals', 'overview'],
  )

  function reset() {
    setFile(null)
    setPreview(null)
    setMapping({})
    setResult(null)
  }

  async function choose(chosen: File) {
    setFile(chosen)
    setResult(null)
    const body = await upload.mutateAsync({ file: chosen, commit: false }).catch(() => null)
    if (!body) return
    setPreview(body)
    setMapping(body.mapping)
  }

  async function commit() {
    if (!file) return
    const body = await upload.mutateAsync({ file, mapping, commit: true }).catch(() => null)
    if (!body) return
    setResult(body)
    toast(`${body.created} ${ENTITY_NOUN[entity]} imported`)
    await invalidate(entity, 'overview')
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        reset()
        onClose()
      }}
      title={`Import ${ENTITY_NOUN[entity]}`}
      width={640}
      footer={
        <>
          <Button
            onClick={() => {
              reset()
              onClose()
            }}
          >
            Close
          </Button>
          {preview && !result && (
            <Button variant="primary" loading={upload.isPending} onClick={() => void commit()}>
              Import {preview.total} {ENTITY_NOUN[entity]}
            </Button>
          )}
        </>
      }
    >
      <input
        ref={inputRef}
        type="file"
        accept=".csv,text/csv"
        className="hidden"
        onChange={(event) => {
          const chosen = event.target.files?.[0]
          if (chosen) void choose(chosen)
        }}
      />

      {!preview && !result && (
        <div className="flex flex-col items-center gap-3 rounded-card border border-dashed border-line-strong px-4 py-8 text-center">
          <Upload className="size-5 text-muted" aria-hidden />
          <p className="text-[13.5px]">
            {file ? file.name : 'Choose a CSV file (2 MB max).'}
          </p>
          <p className="max-w-sm text-[12.5px] text-muted">
            The first row must name the columns. You will see the first ten rows and can correct the column mapping before anything is
            written.
          </p>
          <Button onClick={() => inputRef.current?.click()} loading={upload.isPending}>
            {file ? 'Choose another file' : 'Choose file'}
          </Button>
          {upload.error && <p className="text-[12.5px] text-danger">{upload.error.message}</p>}
        </div>
      )}

      {preview && !result && (
        <div className="flex flex-col gap-4">
          <p className="text-[13px] text-muted">
            {preview.total} rows read{preview.ragged ? `, ${preview.ragged} with extra columns ignored` : ''}. Map each column:
          </p>
          <div className="grid gap-2 sm:grid-cols-2">
            {preview.columns.map((column) => (
              <label key={column} className="flex items-center gap-2 rounded-control border border-line px-2.5 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{column}</span>
                <Select
                  value={mapping[column] ?? ''}
                  onChange={(event) => setMapping({ ...mapping, [column]: event.target.value })}
                  className="h-8 w-[140px] text-[12.5px]"
                  aria-label={`Map ${column}`}
                >
                  <option value="">Ignore</option>
                  {preview.targets.map((target) => (
                    <option key={target.key} value={target.key}>
                      {target.label}
                    </option>
                  ))}
                </Select>
              </label>
            ))}
          </div>
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full text-left text-[12.5px]">
              <thead className="bg-bg/60 text-muted">
                <tr>
                  {preview.columns.map((column) => (
                    <th key={column} className="whitespace-nowrap px-3 py-2 font-medium">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {preview.rows.map((row, index) => (
                  <tr key={index}>
                    {preview.columns.map((column) => (
                      <td key={column} className="max-w-[180px] truncate px-3 py-1.5">
                        {row[mapping[column]] ?? ''}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {upload.error && <p className="text-[12.5px] text-danger">{upload.error.message}</p>}
        </div>
      )}

      {result && (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-2 rounded-control bg-success-soft px-3 py-2 text-[13px] text-success">
            <Download className="size-4" aria-hidden />
            Imported {result.created} of {result.total} rows{result.skipped ? `, skipped ${result.skipped}` : ''}.
          </div>
          {result.errors.length > 0 && (
            <ul className="max-h-[220px] overflow-y-auto rounded-card border border-line p-3 text-[12.5px]">
              {result.errors.map((error) => (
                <li key={`${error.row}-${error.message}`} className="flex gap-2 py-0.5">
                  <span className="w-12 shrink-0 tabular-nums text-faint">row {error.row}</span>
                  <span className="min-w-0 flex-1 text-muted">{error.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {upload.isPending && (
        <p className="mt-3 flex items-center gap-2 text-[12.5px] text-muted">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Reading the file…
        </p>
      )}
    </Dialog>
  )
}

