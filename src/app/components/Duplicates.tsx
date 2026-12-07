import { Copy, X } from 'lucide-react'
import { useState } from 'react'

import type { DuplicateCluster } from '../lib/api'
import { api, useApiMutation, useDuplicates } from '../lib/api'
import { Button, Dialog, useToast } from './ui'

/**
 * "Possible duplicates" on a list page, and the side-by-side dialog that merges
 * one cluster: choose which record to keep, the rest are folded into it.
 */
export function DuplicatesBanner({ entity }: { entity: 'contacts' | 'companies' }) {
  const { data } = useDuplicates(entity)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<DuplicateCluster | null>(null)
  const clusters = data?.clusters ?? []

  if (!clusters.length) return null

  return (
    <>
      <div className="mt-4 flex flex-wrap items-center gap-3 rounded-card border border-warning/30 bg-warning-soft px-4 py-3 text-[13px] text-warning">
        <Copy className="size-4 shrink-0" aria-hidden />
        <p className="min-w-0 flex-1">
          <span className="font-medium">{clusters.length} possible duplicate{clusters.length === 1 ? '' : 's'}</span> — same email,
          phone{entity === 'companies' ? ', domain' : ''} or a very similar name.
        </p>
        <Button size="sm" onClick={() => setOpen(true)}>
          Review
        </Button>
      </div>

      <Dialog open={open} onClose={() => setOpen(false)} title="Possible duplicates" width={640}>
        <ul className="flex flex-col gap-2">
          {clusters.map((cluster) => (
            <li key={`${cluster.reason}-${cluster.key}`} className="flex items-center gap-3 rounded-control border border-line px-3 py-2">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] font-medium">{cluster.records.map((record) => record.name).join(' · ')}</span>
                <span className="block truncate text-[12px] text-muted">
                  Matched on {cluster.reason}: {cluster.key}
                </span>
              </span>
              <Button size="sm" onClick={() => setActive(cluster)}>
                Merge
              </Button>
            </li>
          ))}
        </ul>
      </Dialog>

      {active && <MergeDialog entity={entity} cluster={active} onClose={() => setActive(null)} />}
    </>
  )
}

function MergeDialog({
  entity,
  cluster,
  onClose,
}: {
  entity: 'contacts' | 'companies'
  cluster: DuplicateCluster
  onClose: () => void
}) {
  const toast = useToast()
  const [primaryId, setPrimaryId] = useState(cluster.records[0]?.id ?? '')
  const merge = useApiMutation(
    () =>
      api('/merge', {
        method: 'POST',
        json: { entity, primaryId, mergeIds: cluster.records.filter((record) => record.id !== primaryId).map((record) => record.id) },
      }),
    ['contacts', 'companies', 'deals', 'contact', 'company', 'overview', 'duplicates', 'tasks'],
    {
      onSuccess: () => {
        toast('Records merged')
        onClose()
      },
    },
  )

  return (
    <Dialog
      open
      onClose={onClose}
      title="Merge duplicates"
      width={620}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={merge.isPending} onClick={() => merge.mutate(undefined)}>
            Keep the selected record
          </Button>
        </>
      }
    >
      <p className="text-[13px] text-muted">
        The record you keep gains the others' notes, {entity === 'contacts' ? 'deals, tasks, files' : 'people, deals, activity'} and any
        detail it was missing. The others are deleted.
      </p>
      <div className="mt-4 grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(cluster.records.length, 3)}, minmax(0, 1fr))` }}>
        {cluster.records.map((record) => {
          const chosen = record.id === primaryId
          return (
            <label
              key={record.id}
              className={`cursor-pointer rounded-control border p-3 transition-colors ${
                chosen ? 'border-fg bg-surface-2' : 'border-line hover:border-line-strong'
              }`}
            >
              <span className="flex items-center gap-2">
                <input type="radio" name="merge-primary" checked={chosen} onChange={() => setPrimaryId(record.id)} className="accent-[var(--color-fg)]" />
                <span className="truncate text-[13px] font-medium">{record.name}</span>
              </span>
              <span className="mt-2 block truncate text-[12px] text-muted">{record.email ?? record.phone ?? record.domain ?? '—'}</span>
              {chosen && <span className="mt-1 block text-[11.5px] font-medium text-success">Kept</span>}
            </label>
          )
        })}
      </div>
      {merge.error && <p className="mt-3 text-[12.5px] text-danger">{merge.error.message}</p>}
    </Dialog>
  )
}

/** The detail-page hint: "this record looks like another one". */
export function DuplicateHint({ entity, id, label }: { entity: 'contacts' | 'companies'; id: string | undefined; label: string }) {
  const { data } = useDuplicates(entity)
  const cluster = data?.clusters.find((c) => c.records.some((record) => record.id === id))
  if (!cluster || !id) return null
  const others = cluster.records.filter((record) => record.id !== id)
  if (!others.length) return null
  return (
    <div className="flex items-start gap-2 rounded-control border border-warning/30 bg-warning-soft px-3 py-2 text-[12.5px] text-warning">
      <X className="mt-0.5 size-3.5 shrink-0 rotate-45" aria-hidden />
      <p>
        {label} looks like {others.map((record) => record.name).join(', ')}. Merge them from the {entity} list.
      </p>
    </div>
  )
}
