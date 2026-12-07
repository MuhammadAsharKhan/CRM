// Saved segments bar, shared by every list page.
//
// It reads the filters the page already put in the URL, so "save current
// filters" needs no per-page wiring; applying a segment sets `?segment=<id>`
// and the server fills in the saved values before building the query.

import { useState } from 'react'
import { useSearchParams } from 'react-router'
import { Bookmark, Trash2 } from 'lucide-react'

import type { SegmentEntityName } from '../lib/showcase-api'
import { useCreateSegment, useDeleteSegment, useSegments } from '../lib/showcase-api'
import { cx } from '../lib/cx'
import { Button, Input, Select, useToast } from './ui'

/** Params that describe the view rather than the filter. */
const IGNORED = new Set(['page', 'segment', 'new', 'deal'])

export function SegmentsBar({ entity, className }: { entity: SegmentEntityName; className?: string }) {
  const [params, setParams] = useSearchParams()
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const { data } = useSegments(entity)
  const create = useCreateSegment(entity)
  const remove = useDeleteSegment(entity)
  const toast = useToast()
  const activeId = params.get('segment') ?? ''

  const current: Record<string, string> = {}
  for (const [key, value] of params.entries()) if (!IGNORED.has(key) && value) current[key] = value

  const segments = data?.items ?? []
  const active = segments.find((segment) => segment.id === activeId)

  function apply(id: string) {
    const next = new URLSearchParams(params)
    if (id) next.set('segment', id)
    else next.delete('segment')
    next.delete('page')
    // The filter values themselves stay; the server prefers them over the
    // segment's when both are present.
    setParams(next, { replace: true })
  }

  async function save() {
    if (!name.trim()) return
    try {
      await create.mutateAsync({ name: name.trim(), filters: current, isShared: false })
      setName('')
      setNaming(false)
      toast('Segment saved')
    } catch (error) {
      toast(error instanceof Error ? error.message : 'The segment could not be saved', 'danger')
    }
  }

  return (
    <div className={cx('flex flex-wrap items-center gap-2', className)}>
      <Select
        aria-label="Saved segments"
        value={activeId}
        onChange={(event) => apply(event.target.value)}
        className="h-8 w-auto min-w-[150px] text-[12.5px]"
      >
        <option value="">All {entity}</option>
        {segments.map((segment) => (
          <option key={segment.id} value={segment.id}>
            {segment.isShared ? '★ ' : ''}
            {segment.name}
          </option>
        ))}
      </Select>

      {active && (
        <button
          type="button"
          aria-label={`Delete segment ${active.name}`}
          title="Delete this segment"
          onClick={() => {
            void remove.mutateAsync(active.id).then(() => apply(''))
          }}
          className="grid size-8 place-items-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-danger"
        >
          <Trash2 className="size-3.5" />
        </button>
      )}

      {naming ? (
        <span className="flex items-center gap-1.5">
          <Input
            autoFocus
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void save()
              if (event.key === 'Escape') setNaming(false)
            }}
            placeholder="Segment name"
            aria-label="Segment name"
            className="h-8 w-[150px] text-[12.5px]"
          />
          <Button size="sm" onClick={() => void save()} loading={create.isPending} disabled={!name.trim()}>
            Save
          </Button>
        </span>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setNaming(true)} disabled={Object.keys(current).length === 0} title={Object.keys(current).length ? 'Save the filters on this page' : 'Set a filter first'}>
          <Bookmark className="size-3.5" />
          Save filters
        </Button>
      )}
    </div>
  )
}
