import { X } from 'lucide-react'
import { useState } from 'react'

import { useBulkAssign, useMembers, useSetAssignee } from '../lib/api'
import { Button, Select } from './ui'

/** id → display name for attribution and timelines. Never throws on unknown ids. */
export function useMemberNames(): (id: string | null | undefined) => string {
  const { data } = useMembers()
  const names = new Map((data?.items ?? []).map((member) => [member.id, member.name]))
  return (id) => (id ? names.get(id) ?? 'Someone' : 'Unassigned')
}

/** Inline assignee control for a detail page or drawer. */
export function AssigneePicker({
  path,
  id,
  value,
  className,
}: {
  path: 'contacts' | 'companies' | 'deals' | 'tasks'
  id: string
  value: string | null
  className?: string
}) {
  const { data, isLoading } = useMembers()
  const setAssignee = useSetAssignee()
  return (
    <Select
      aria-label="Assignee"
      className={className}
      value={value ?? ''}
      disabled={isLoading || setAssignee.isPending}
      onChange={(event) => setAssignee.mutate({ path, id, assigneeId: event.target.value || null })}
    >
      <option value="">Unassigned</option>
      {(data?.items ?? []).map((member) => (
        <option key={member.id} value={member.id}>
          {member.name}
          {member.isYou ? ' (you)' : ''}
        </option>
      ))}
    </Select>
  )
}

/** "Assigned to … · Added by … · Updated by …", the attribution line for a record. */
export function Attribution({
  assigneeId,
  createdBy,
  updatedBy,
}: {
  assigneeId: string | null
  createdBy: string | null
  updatedBy: string | null
}) {
  const nameOf = useMemberNames()
  return (
    <p className="text-[12.5px] text-faint">
      Assigned to <span className={assigneeId ? 'text-muted' : 'text-faint'}>{nameOf(assigneeId)}</span>
      <span className="px-1.5 text-line">·</span>
      Added by {nameOf(createdBy)}
      <span className="px-1.5 text-line">·</span>
      Updated by {nameOf(updatedBy)}
    </p>
  )
}

/** Appears above a list once rows are selected; assigns all of them at once. */
export function BulkAssignBar({
  table,
  ids,
  onClear,
}: {
  table: 'contacts' | 'deals'
  ids: string[]
  onClear: () => void
}) {
  const { data } = useMembers()
  const bulk = useBulkAssign(table)
  const [assignee, setAssignee] = useState('')
  if (!ids.length) return null

  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded-control border border-line bg-surface-2/60 px-3 py-2 text-[13px]">
      <span className="font-medium">
        {ids.length} selected
      </span>
      <Select
        aria-label="Assign selected to"
        className="h-8 w-[180px] text-[12.5px]"
        value={assignee}
        onChange={(event) => setAssignee(event.target.value)}
      >
        <option value="">Assign to…</option>
        <option value="unassigned">Unassigned</option>
        {(data?.items ?? []).map((member) => (
          <option key={member.id} value={member.id}>
            {member.name}
            {member.isYou ? ' (you)' : ''}
          </option>
        ))}
      </Select>
      <Button
        size="sm"
        variant="primary"
        disabled={!assignee}
        loading={bulk.isPending}
        onClick={() =>
          bulk.mutate({ ids, assigneeId: assignee === 'unassigned' ? null : assignee }, { onSuccess: () => {
            setAssignee('')
            onClear()
          } })
        }
      >
        Assign
      </Button>
      {bulk.error && <span className="text-[12.5px] text-danger">{bulk.error.message}</span>}
      <button type="button" onClick={onClear} className="ml-auto grid size-7 place-items-center rounded-tile text-faint hover:bg-surface hover:text-fg" aria-label="Clear selection">
        <X className="size-3.5" />
      </button>
    </div>
  )
}
