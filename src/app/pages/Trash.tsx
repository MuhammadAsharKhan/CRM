// Trash: everything deleted in this workspace, grouped by what it was.
//
// A delete is reversible for 30 days. Restore is open to anyone who can edit
// the workspace; permanent delete is owner-only and asks once more.

import { Link } from 'react-router'
import { RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { Badge, Button, EmptyState, ErrorState, PageHeader, Skeleton, useToast } from '../components/ui'
import { useMe } from '../lib/api'
import { cx } from '../lib/cx'
import { relativeTime } from '../lib/format'
import { useHref } from '../lib/nav'
import type { TrashEntry } from '../lib/showcase-api'
import { usePurgeTrash, useRestoreTrash, useTrash } from '../lib/showcase-api'

const GROUPS: { key: 'contacts' | 'companies' | 'deals' | 'tasks' | 'activities' | 'files'; label: string; path?: string }[] = [
  { key: 'contacts', label: 'Contacts', path: '/contacts' },
  { key: 'companies', label: 'Companies', path: '/companies' },
  { key: 'deals', label: 'Deals', path: '/deals' },
  { key: 'tasks', label: 'Tasks', path: '/tasks' },
  { key: 'activities', label: 'Activities' },
  { key: 'files', label: 'Files' },
]

export function Trash() {
  const trash = useTrash()
  const restore = useRestoreTrash()
  const purge = usePurgeTrash()
  const { data: me } = useMe()
  const toast = useToast()
  const href = useHref()
  const [confirming, setConfirming] = useState<string | null>(null)
  const owner = me?.workspace.role === 'owner'
  const demo = me?.workspace.demoMode === true

  const total = trash.data ? Object.values(trash.data.items).reduce((sum, list) => sum + list.length, 0) : 0

  async function onRestore(entity: string, entry: TrashEntry) {
    try {
      await restore.mutateAsync({ entity, id: entry.id })
      toast(`Restored “${entry.label}”`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That could not be restored', 'danger')
    }
  }

  async function onPurge(entity: string, entry: TrashEntry) {
    try {
      await purge.mutateAsync({ entity, id: entry.id })
      setConfirming(null)
      toast(`Deleted “${entry.label}” permanently`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'That could not be deleted', 'danger')
    }
  }

  return (
    <div className="mx-auto max-w-[1000px] p-5 sm:p-8">
      <PageHeader
        title="Trash"
        subtitle={trash.data ? `${total} ${total === 1 ? 'item' : 'items'} · kept for ${trash.data.retentionDays} days, then removed for good` : 'Deleted records, kept for 30 days'}
      />

      {trash.error ? (
        <ErrorState error={trash.error} onRetry={() => void trash.refetch()} />
      ) : trash.isLoading ? (
        <div className="mt-6 flex flex-col gap-2">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="h-16" />
          ))}
        </div>
      ) : total === 0 ? (
        <div className="mt-8">
          <EmptyState icon={<Trash2 />} title="The trash is empty" description="Deleted contacts, companies, deals, tasks, notes and files land here for 30 days." />
        </div>
      ) : (
        <div className="mt-6 flex flex-col gap-6">
          {GROUPS.map((group) => {
            const items = trash.data?.items[group.key] ?? []
            if (!items.length) return null
            return (
              <section key={group.key}>
                <h2 className="text-[13px] font-semibold">
                  {group.label} <span className="font-normal text-faint">({items.length})</span>
                </h2>
                <ul className="mt-2 divide-y divide-line rounded-card border border-line">
                  {items.map((entry) => {
                    const key = `${group.key}:${entry.id}`
                    return (
                      <li key={entry.id} className="flex items-center gap-3 px-3 py-2.5">
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13.5px]">{entry.label}</p>
                          <p className="text-[11.5px] text-faint">
                            Deleted {relativeTime(entry.deletedAt)} · removed permanently {relativeTime(entry.purgesAt)}
                          </p>
                        </div>
                        <Button size="sm" variant="ghost" onClick={() => void onRestore(group.key, entry)} loading={restore.isPending} disabled={demo}>
                          <RotateCcw className="size-3.5" />
                          Restore
                        </Button>
                        {owner && !demo && (
                          <button
                            type="button"
                            onClick={() => (confirming === key ? void onPurge(group.key, entry) : setConfirming(key))}
                            className={cx(
                              'h-8 rounded-tile px-2 text-[12px] font-medium transition-colors',
                              confirming === key ? 'bg-danger text-white' : 'text-muted hover:bg-surface-2 hover:text-danger',
                            )}
                          >
                            {confirming === key ? 'Click again to delete' : 'Delete permanently'}
                          </button>
                        )}
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </div>
      )}

      {!owner && total > 0 && (
        <p className="mt-6 text-[12px] text-faint">Only the workspace owner can delete something permanently.</p>
      )}
      <p className="mt-6">
        <Link to={href('/overview')} className="text-[12.5px] text-muted hover:text-fg">
          Back to overview
        </Link>
        {trash.data && <Badge className="ml-3">{trash.data.retentionDays}-day retention</Badge>}
      </p>
    </div>
  )
}
