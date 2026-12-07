import {
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCorners,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useQueryClient } from '@tanstack/react-query'
import { Calendar, Handshake, LayoutGrid, List, Pencil, Plus, Trash2, Upload } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import { EnrollButton, EnrollmentStatus, UseTemplateButton } from '../components/Automation'
import { AiDraftButton, ShareButton } from '../components/Differentiators'
import { CustomFieldValues } from '../components/CustomFields'
import { ExportButton, ImportDialog } from '../components/ImportExport'
import { DealForm } from '../components/forms'
import { Pagination } from '../components/Pagination'
import { AssigneePicker, Attribution, BulkAssignBar } from '../components/assignee'
import { ActivityTimeline, FilesPanel, NoteComposer } from '../components/records'
import { Avatar, Badge, Button, Checkbox, CompanyMark, ConfirmDialog, Drawer, EmptyState, ErrorState, PageHeader, Select, Skeleton, Spinner, useToast } from '../components/ui'
import { ApiError, api, fetchStageSlice, useApiMutation, useDeal, useDealsBoard, useDealsList, usePipelines } from '../lib/api'
import { cx } from '../lib/cx'
import { money, moneyCompact, shortDate } from '../lib/format'
import { useHref } from '../lib/nav'
import { DEAL_STAGES, type Deal, type PipelineStage } from '../../shared/types'

/** Stage colour by key: the workspace's own stages first, the built-in ones after. */
const stageDot: Record<string, string> = {
  lead: 'bg-line-strong',
  qualified: 'bg-[#9d99f0]',
  proposal: 'bg-accent',
  negotiation: 'bg-info',
  won: 'bg-success',
  lost: 'bg-danger',
}

/** Columns when no pipeline has loaded yet: the stages the app shipped with. */
const FALLBACK_STAGES: PipelineStage[] = DEAL_STAGES.map((stage, index) => ({
  id: stage.key,
  key: stage.key,
  label: stage.label,
  probability: 0,
  position: index,
  color: null,
}))

const dotFor = (stage: string) => stageDot[stage] ?? 'bg-line-strong'
const labelFor = (stages: PipelineStage[], stage: string) =>
  stages.find((s) => s.key === stage)?.label ?? DEAL_STAGES.find((s) => s.key === stage)?.label ?? stage

export function Deals() {
  const [params, setParams] = useSearchParams()
  const [view, setView] = useState<'board' | 'list'>('board')
  const [creating, setCreating] = useState<string | null>(null)
  const [pipelineChoice, setPipelineChoice] = useState<string | null>(null)
  const [rottingOnly, setRottingOnly] = useState(false)
  const [listPage, setListPage] = useState(0)
  const [importing, setImporting] = useState(false)
  const [more, setMore] = useState<Record<string, Deal[]>>({})
  const [exhausted, setExhausted] = useState<Record<string, boolean>>({})
  const [loadingStage, setLoadingStage] = useState<string | null>(null)
  const pipelines = usePipelines()
  const pipelineList = pipelines.data?.items ?? []
  const pipelineId = pipelineChoice ?? pipelineList.find((p) => p.isDefault)?.id
  const board = useDealsBoard(60, view === 'board', pipelineId, rottingOnly)
  const list = useDealsList(listPage, 50, pipelineId, rottingOnly)
  const stages = board.data?.stages?.length ? board.data.stages : (pipelineList.find((p) => p.id === pipelineId)?.stages ?? FALLBACK_STAGES)
  const forecast = pipelineList.find((p) => p.id === pipelineId)?.forecast
  const selected = params.get('deal')

  // First slice from the board query, then whatever "Show more" loaded per column.
  const items = useMemo(() => {
    const seen = new Set<string>()
    return [...(board.data?.items ?? []), ...Object.values(more).flat()].filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)))
  }, [board.data, more])
  const open = items.filter((d) => !['won', 'lost'].includes(d.stage))

  // After a mutation we re-offer "Show more" but keep already-loaded cards, so a
  // drag does not make the extra pages vanish under the cursor.
  function resetExtras() {
    setExhausted({})
  }

  async function loadStage(stage: string) {
    const column = items
      .filter((d) => d.stage === stage)
      .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id))
    const last = column[column.length - 1]
    if (!last || loadingStage) return
    setLoadingStage(stage)
    try {
      const slice = await fetchStageSlice(stage, `${last.position}|${last.id}`, 50, pipelineId)
      setMore((prev) => ({ ...prev, [stage]: [...(prev[stage] ?? []), ...slice.items] }))
      if (!slice.nextCursor) setExhausted((prev) => ({ ...prev, [stage]: true }))
    } finally {
      setLoadingStage(null)
    }
  }

  const isLoading = view === 'board' ? board.isLoading : list.isLoading
  const failure = view === 'board' ? board.error : list.error
  const retry = () => void (view === 'board' ? board.refetch() : list.refetch())

  return (
    <div className="flex h-full flex-col">
      <div className="mx-auto w-full max-w-[1400px] px-5 pt-5 sm:px-8 sm:pt-8">
        <PageHeader
          title="Deals"
          subtitle={
            view === 'board'
              ? board.data
                ? `${money(open.reduce((s, d) => s + d.value, 0))} across ${open.length} open deals${forecast ? ` · ${money(forecast.weightedValue)} weighted` : ''}`
                : undefined
              : list.data
                ? `${list.data.total} ${list.data.total === 1 ? 'deal' : 'deals'}`
                : undefined
          }
          actions={
            <>
              {pipelineList.length > 1 && (
                <Select
                  value={pipelineId ?? ''}
                  onChange={(event: React.ChangeEvent<HTMLSelectElement>) => setPipelineChoice(event.target.value)}
                  aria-label="Pipeline"
                  className="w-[170px]"
                >
                  {pipelineList.map((pipeline) => (
                    <option key={pipeline.id} value={pipeline.id}>
                      {pipeline.name}
                    </option>
                  ))}
                </Select>
              )}
              <Button variant={rottingOnly ? 'primary' : 'secondary'} onClick={() => setRottingOnly((value) => !value)} title="Only deals the daily job flagged as going cold">
                Rotting
              </Button>
              <ExportButton entity="deals" />
              <Button onClick={() => setImporting(true)}>
                <Upload />
                Import
              </Button>
              <div className="grid h-9 grid-cols-2 rounded-control border border-line-strong bg-surface p-0.5">
                {(
                  [
                    ['board', LayoutGrid, 'Board'],
                    ['list', List, 'List'],
                  ] as const
                ).map(([key, Icon, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-label={label}
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                    className={cx('grid w-9 place-items-center rounded-[9px] transition-colors', view === key ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg')}
                  >
                    <Icon className="size-4" />
                  </button>
                ))}
              </div>
              <Button variant="primary" onClick={() => setCreating('lead')}>
                <Plus />
                New deal
              </Button>
            </>
          }
        />
      </div>

      {failure ? (
        <div className="mx-auto mt-6 w-full max-w-[1400px] px-5 sm:px-8">
          <div className="rounded-card border border-line">
            <ErrorState error={failure} onRetry={retry} />
          </div>
        </div>
      ) : isLoading ? (
        <div className="mx-auto mt-6 grid w-full max-w-[1400px] grid-cols-6 gap-3 px-5 sm:px-8">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[300px] rounded-card" />
          ))}
        </div>
      ) : view === 'board' ? (
        <Board
          deals={items}
          stages={stages}
          onOpen={(id) => setParams({ deal: id })}
          onAdd={(stage) => setCreating(stage)}
          hasMore={(stage) => Boolean(board.data?.hasMore?.[stage]) && !exhausted[stage]}
          onLoadMore={loadStage}
          loadingStage={loadingStage}
          onReset={resetExtras}
        />
      ) : (
        <>
          <ListView
            deals={list.data?.items ?? []}
            stages={stages}
            onOpen={(id) => setParams({ deal: id })}
            onCreate={() => setCreating('lead')}
          />
          {list.data && (
            <div className="mx-auto w-full max-w-[1400px] px-5 pb-8 sm:px-8">
              <Pagination page={list.data.page} pageSize={list.data.pageSize} total={list.data.total} onPage={setListPage} label="deals" />
            </div>
          )}
        </>
      )}

      <ImportDialog entity="deals" open={importing} onClose={() => setImporting(false)} />
      <DealForm open={creating !== null} onClose={() => setCreating(null)} defaults={{ stage: creating ?? 'lead' }} />
      <DealDrawer id={selected} stages={stages} onClose={() => setParams({})} />
    </div>
  )
}

// Board

function Board({
  deals,
  stages,
  onOpen,
  onAdd,
  hasMore,
  onLoadMore,
  loadingStage,
  onReset,
}: {
  deals: Deal[]
  stages: PipelineStage[]
  onOpen: (id: string) => void
  onAdd: (stage: string) => void
  hasMore: (stage: string) => boolean
  onLoadMore: (stage: string) => void
  loadingStage: string | null
  onReset: () => void
}) {
  const client = useQueryClient()
  const [local, setLocal] = useState(deals)
  const [activeId, setActiveId] = useState<string | null>(null)
  useEffect(() => setLocal(deals), [deals])

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))
  const toast = useToast()
  // The server owns the position: the client sends neighbours plus the version it
  // loaded, and a conflict (409) means someone else moved it first.
  const move = useApiMutation(
    (input: { id: string; stage: string; afterId: string | null; beforeId: string | null; version: number }) =>
      api(`/deals/${input.id}`, { method: 'PATCH', json: input }),
    ['deals-board', 'deals-list', 'deal', 'overview', 'contact', 'company'],
    {
      onSuccess: onReset,
      onError: (error) => {
        setLocal(deals)
        if (error instanceof ApiError && error.status === 409) {
          toast(error.message)
          void client.invalidateQueries({ queryKey: ['deals-board'] })
          return
        }
        toast(error instanceof Error ? error.message : 'Could not move that deal.')
      },
    },
  )

  const columns = useMemo(
    () =>
      stages.map((s) => ({
        key: s.key,
        label: s.label,
        deals: local.filter((d) => d.stage === s.key).sort((a, b) => a.position - b.position),
      })),
    [local, stages],
  )
  const byId = useMemo(() => new Map(local.map((d) => [d.id, d])), [local])

  function findStage(id: string): string | undefined {
    if (stages.some((s) => s.key === id)) return id
    return byId.get(id)?.stage
  }

  function onDragStart(e: DragStartEvent) {
    setActiveId(String(e.active.id))
  }

  function onDragOver(e: DragOverEvent) {
    const { active, over } = e
    if (!over) return
    const from = findStage(String(active.id))
    const to = findStage(String(over.id))
    if (!from || !to || from === to) return
    // Move the card into the hovered column so the layout previews the drop.
    setLocal((prev) => {
      const target = prev.filter((d) => d.stage === to).sort((a, b) => a.position - b.position)
      const overIndex = target.findIndex((d) => d.id === over.id)
      const before = overIndex >= 0 ? target[overIndex] : undefined
      const after = overIndex >= 0 ? target[overIndex - 1] : target[target.length - 1]
      const position = positionBetween(after?.position, before?.position)
      return prev.map((d) => (d.id === active.id ? { ...d, stage: to, position } : d))
    })
  }

  function onDragEnd(e: DragEndEvent) {
    const { active, over } = e
    setActiveId(null)
    if (!over) return
    const dragged = byId.get(String(active.id))
    if (!dragged) return
    const stage = findStage(String(over.id)) ?? dragged.stage
    const column = local.filter((d) => d.stage === stage && d.id !== dragged.id).sort((a, b) => a.position - b.position)

    // Neighbours in the target column, excluding the card being moved.
    let afterId: string | null = null
    let beforeId: string | null = null
    if (over.id === stage) {
      afterId = column[column.length - 1]?.id ?? null
    } else if (over.id !== active.id) {
      const overIndex = column.findIndex((d) => d.id === over.id)
      // Before the drag the card lived above (movingDown) or below the card it is over now.
      const parked = deals.find((d) => d.id === dragged.id)?.position ?? dragged.position
      const movingDown = overIndex >= 0 && parked < column[overIndex].position
      afterId = (movingDown ? column[overIndex] : column[overIndex - 1])?.id ?? null
      beforeId = (movingDown ? column[overIndex + 1] : column[overIndex])?.id ?? null
    } else {
      afterId = column[column.length - 1]?.id ?? null
    }

    // Optimistic preview only; the server returns the authoritative position.
    const preview = positionBetween(
      afterId ? byId.get(afterId)?.position : undefined,
      beforeId ? byId.get(beforeId)?.position : undefined,
    )
    const next = local.map((d) => (d.id === dragged.id ? { ...d, stage, position: preview } : d))
    setLocal(next)
    client.setQueriesData<{ items: Deal[]; hasMore: Record<string, boolean>; perStage: number }>({ queryKey: ['deals-board'] }, (old) =>
      old ? { ...old, items: next } : old,
    )
    move.mutate({ id: dragged.id, stage, afterId, beforeId, version: dragged.version })
  }

  const active = activeId ? byId.get(activeId) : undefined

  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => (setActiveId(null), setLocal(deals))}>
      <div className="scrollbar-thin mt-6 flex-1 overflow-x-auto px-5 pb-6 sm:px-8">
        <div className="mx-auto grid h-full min-w-[1180px] max-w-[1400px] grid-cols-6 gap-3">
          {columns.map((col) => (
            <Column
              key={col.key}
              stage={col.key}
              label={col.label}
              deals={col.deals}
              onOpen={onOpen}
              onAdd={() => onAdd(col.key)}
              hasMore={hasMore(col.key)}
              onLoadMore={() => onLoadMore(col.key)}
              loading={loadingStage === col.key}
            />
          ))}
        </div>
      </div>
      <DragOverlay dropAnimation={{ duration: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }}>
        {active && <DealCard deal={active} overlay />}
      </DragOverlay>
    </DndContext>
  )
}

function positionBetween(after: number | undefined, before: number | undefined): number {
  if (after === undefined && before === undefined) return 0
  if (after === undefined) return (before as number) - 1
  if (before === undefined) return after + 1
  return (after + before) / 2
}

function Column({
  stage,
  label,
  deals,
  onOpen,
  onAdd,
  hasMore,
  onLoadMore,
  loading,
}: {
  stage: string
  label: string
  deals: Deal[]
  onOpen: (id: string) => void
  onAdd: () => void
  hasMore: boolean
  onLoadMore: () => void
  loading: boolean
}) {
  const { setNodeRef, isOver } = useDroppable({ id: stage })
  const total = deals.reduce((s, d) => s + d.value, 0)
  return (
    <section className="flex min-h-0 flex-col">
      <header className="flex h-9 items-center gap-2 px-1">
        <span className={cx('round size-2', dotFor(stage))} />
        <h2 className="text-[13px] font-semibold">{label}</h2>
        <span className="text-[12.5px] tabular-nums text-faint">{deals.length}</span>
        <span className="ml-auto text-[12.5px] tabular-nums text-muted">{moneyCompact(total)}</span>
      </header>
      <div
        ref={setNodeRef}
        className={cx('flex min-h-[160px] flex-1 flex-col gap-2 rounded-card border border-dashed p-2 transition-colors', isOver ? 'border-accent/50 bg-accent-soft/40' : 'border-transparent bg-bg/70')}
      >
        <SortableContext items={deals.map((d) => d.id)} strategy={verticalListSortingStrategy}>
          {deals.map((d) => (
            <SortableCard key={d.id} deal={d} onOpen={() => onOpen(d.id)} />
          ))}
        </SortableContext>
        {deals.length === 0 && !hasMore && <p className="px-2 py-3 text-center text-[12px] text-faint">No deals</p>}
        {hasMore && (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loading}
            className="flex h-8 shrink-0 items-center justify-center rounded-control text-[12px] text-muted transition-colors hover:bg-surface hover:text-fg disabled:opacity-60"
          >
            {loading ? 'Loading…' : 'Show more'}
          </button>
        )}
        <button
          type="button"
          onClick={onAdd}
          className="flex h-9 items-center justify-center gap-1.5 rounded-control text-[12.5px] text-faint transition-colors hover:bg-surface hover:text-fg"
        >
          <Plus className="size-3.5" />
          Add
        </button>
      </div>
    </section>
  )
}

function SortableCard({ deal, onOpen }: { deal: Deal; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: deal.id })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} {...attributes} {...listeners} className={cx(isDragging && 'opacity-30')}>
      <DealCard deal={deal} onOpen={onOpen} />
    </div>
  )
}

function DealCard({ deal, onOpen, overlay }: { deal: Deal; onOpen?: () => void; overlay?: boolean }) {
  return (
    <article
      onClick={onOpen}
      className={cx(
        'cursor-grab rounded-[14px] border border-line bg-surface p-3 text-left shadow-card transition-[box-shadow,border-color] hover:border-line-strong active:cursor-grabbing',
        overlay && 'rotate-[1.5deg] cursor-grabbing shadow-pop',
      )}
    >
      <p className="flex items-start gap-1.5 text-[13.5px] font-medium leading-snug">
        {deal.rotting && <span aria-label="Rotting" title="No activity for a while" className="round mt-1.5 size-1.5 shrink-0 bg-danger" />}
        <span className="line-clamp-2">{deal.title}</span>
      </p>
      {deal.companyName && <p className="mt-0.5 truncate text-[12.5px] text-muted">{deal.companyName}</p>}
      <div className="mt-3 flex items-center justify-between">
        <span className="text-[13px] font-semibold tabular-nums">{money(deal.value)}</span>
        <div className="flex items-center gap-2">
          {deal.closeDate && (
            <span className="inline-flex items-center gap-1 text-[11.5px] tabular-nums text-faint">
              <Calendar className="size-3" />
              {shortDate(deal.closeDate)}
            </span>
          )}
          {deal.contactName && <Avatar name={deal.contactName} hue={deal.contactHue ?? 220} size={22} />}
        </div>
      </div>
    </article>
  )
}

// List

function ListView({
  deals,
  stages,
  onOpen,
  onCreate,
}: {
  deals: Deal[]
  stages: PipelineStage[]
  onOpen: (id: string) => void
  onCreate: () => void
}) {
  const sorted = [...deals].sort((a, b) => b.updatedAt - a.updatedAt)
  const [selected, setSelected] = useState<string[]>([])
  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  const allSelected = sorted.length > 0 && sorted.every((d) => selected.includes(d.id))
  return (
    <div className="mx-auto mt-6 w-full max-w-[1400px] px-5 pb-8 sm:px-8">
      <BulkAssignBar table="deals" ids={selected} onClear={() => setSelected([])} />
      <div className="overflow-hidden rounded-card border border-line">
        <table className="w-full table-fixed text-left text-[13.5px]">
          <thead>
            <tr className="h-10 border-b border-line bg-bg/60 text-[12.5px] text-muted">
              <th className="w-10 px-4">
                <Checkbox
                  aria-label="Select all deals"
                  checked={allSelected}
                  onChange={() => setSelected(allSelected ? [] : sorted.map((d) => d.id))}
                />
              </th>
              <th className="w-[32%] px-4 font-medium">Deal</th>
              <th className="hidden w-[20%] px-4 font-medium md:table-cell">Company</th>
              <th className="w-[16%] px-4 font-medium">Stage</th>
              <th className="w-[14%] px-4 text-right font-medium">Value</th>
              <th className="hidden w-[16%] px-4 font-medium sm:table-cell">Close</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {sorted.map((d) => (
              <tr key={d.id} onClick={() => onOpen(d.id)} className="h-13 cursor-pointer transition-colors hover:bg-surface-2/60">
                <td className="px-4" onClick={(event) => event.stopPropagation()}>
                  <Checkbox aria-label={`Select ${d.title}`} checked={selected.includes(d.id)} onChange={() => toggle(d.id)} />
                </td>
                <td className="truncate px-4 font-medium">{d.title}</td>
                <td className="hidden truncate px-4 text-muted md:table-cell">{d.companyName ?? <span className="text-faint">None</span>}</td>
                <td className="px-4">
                  <span className="inline-flex items-center gap-2 text-muted">
                    <span className={cx('round size-2', dotFor(d.stage))} />
                    {labelFor(stages, d.stage)}
                    {d.rotting && <span aria-label="Rotting" title="No activity for a while" className="round size-1.5 bg-danger" />}
                  </span>
                </td>
                <td className="px-4 text-right tabular-nums">{money(d.value)}</td>
                <td className="hidden px-4 tabular-nums text-muted sm:table-cell">{d.closeDate ? shortDate(d.closeDate) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {deals.length === 0 && (
          <EmptyState
            icon={<Handshake />}
            title="No deals yet"
            description="Deals move through stages from lead to won."
            action={
              <Button variant="primary" onClick={onCreate}>
                <Plus />
                New deal
              </Button>
            }
          />
        )}
      </div>
    </div>
  )
}

// Drawer

function DealDrawer({ id, stages, onClose }: { id: string | null; stages: PipelineStage[]; onClose: () => void }) {
  const { data, error, refetch } = useDeal(id)
  const href = useHref()
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const setStage = useApiMutation((stage: string) => api(`/deals/${id}`, { method: 'PATCH', json: { stage } }), ['deals-board', 'deals-list', 'deal', 'overview', 'contact', 'company'])
  const dealStages = data?.stages?.length ? data.stages : stages
  const remove = useApiMutation(() => api(`/deals/${id}`, { method: 'DELETE' }), ['deals-board', 'deals-list', 'overview', 'contact', 'company'], {
    onSuccess: () => {
      setDeleting(false)
      onClose()
    },
  })
  const deal = data?.deal

  return (
    <>
      <Drawer
        open={Boolean(id)}
        onClose={onClose}
        title={deal?.title ?? 'Deal'}
        header={
          deal && (
            <div className="flex items-center gap-2">
              <Badge tone={deal.stage === 'won' ? 'success' : deal.stage === 'lost' ? 'danger' : 'accent'}>{labelFor(dealStages, deal.stage)}</Badge>
              <span className="text-[13px] tabular-nums text-muted">{money(deal.value)}</span>
              <div className="ml-auto flex items-center gap-1">
                <Button variant="ghost" size="icon-sm" aria-label="Edit deal" onClick={() => setEditing(true)}>
                  <Pencil />
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Delete deal" onClick={() => setDeleting(true)}>
                  <Trash2 />
                </Button>
              </div>
            </div>
          )
        }
      >
        {error ? (
          <div className="p-4">
            <ErrorState error={error} onRetry={() => void refetch()} notFoundTitle="Deal not found" />
          </div>
        ) : !deal && id ? (
          <div className="grid place-items-center p-10">
            <Spinner />
          </div>
        ) : deal && (
          <div className="flex flex-col gap-6 p-5">
            <div>
              <h2 className="text-[20px] font-semibold tracking-tight">{deal.title}</h2>
              <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-[13.5px]">
                {deal.companyName && (
                  <Link to={href(`/companies/${deal.companyId}`)} className="inline-flex items-center gap-2 hover:underline">
                    <CompanyMark name={deal.companyName} hue={220} size={22} />
                    {deal.companyName}
                  </Link>
                )}
                {deal.contactName && (
                  <Link to={href(`/contacts/${deal.contactId}`)} className="inline-flex items-center gap-2 hover:underline">
                    <Avatar name={deal.contactName} hue={deal.contactHue ?? 220} size={22} />
                    {deal.contactName}
                  </Link>
                )}
                {deal.closeDate && (
                  <span className="inline-flex items-center gap-1.5 text-muted">
                    <Calendar className="size-3.5" />
                    {shortDate(deal.closeDate)}
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-6 gap-1 rounded-control bg-bg p-1">
              {dealStages.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setStage.mutate(s.key)}
                  className={cx(
                    'h-8 truncate rounded-[9px] px-1 text-[12px] font-medium transition-colors',
                    deal.stage === s.key ? 'bg-surface text-fg shadow-card' : 'text-muted hover:text-fg',
                  )}
                >
                  {s.label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[13px] font-semibold">Assignee</span>
                <AssigneePicker path="deals" id={deal.id} value={deal.assigneeId} className="w-[180px]" />
              </div>
              <Attribution assigneeId={deal.assigneeId} createdBy={deal.createdBy} updatedBy={deal.updatedBy} />
              {(data.customFields?.length ?? 0) > 0 && <CustomFieldValues definitions={data.customFields} data={deal.customData} />}
              <EnrollmentStatus contactId={deal.contactId ?? undefined} dealId={deal.id} />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <UseTemplateButton contactId={deal.contactId ?? undefined} dealId={deal.id} />
              <EnrollButton contactId={deal.contactId ?? undefined} dealId={deal.id} />
              <AiDraftButton
                type={deal.rotting ? 'next_step' : 'followup'}
                recordType="deal"
                recordId={deal.id}
                label={deal.rotting ? 'Suggest next step' : 'Draft follow-up'}
              />
              <ShareButton entityType="deal" entityId={deal.id} entityLabel={deal.title} />
            </div>

            {(deal.nextStep || deal.nextStepAt) && (
              <div className="rounded-control border border-line px-3 py-2">
                <span className="text-[12px] text-faint">Next step</span>
                <p className="text-[13.5px] font-medium">{deal.nextStep ?? 'No description'}</p>
                {deal.nextStepAt && <p className="text-[12px] text-muted">Due {new Date(deal.nextStepAt).toLocaleDateString()}</p>}
              </div>
            )}

            <NoteComposer dealId={deal.id} />
            <div>
              <h3 className="text-[13px] font-semibold">Activity</h3>
              <ActivityTimeline items={data.activities} total={data.activityTotal} target={{ dealId: deal.id }} />
            </div>
            <FilesPanel files={data.files} target={{ dealId: deal.id }} />
          </div>
        )}
      </Drawer>
      <DealForm open={editing} initial={deal} onClose={() => setEditing(false)} />
      <ConfirmDialog
        open={deleting}
        onClose={() => setDeleting(false)}
        onConfirm={() => remove.mutate(undefined)}
        loading={remove.isPending}
        title="Delete this deal?"
        description="Its notes and files are removed too."
      />
    </>
  )
}
