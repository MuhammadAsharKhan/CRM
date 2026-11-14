import { ChevronLeft, ChevronRight } from 'lucide-react'

import { Button } from './ui'

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
  label = 'records',
}: {
  page: number
  pageSize: number
  total: number
  onPage: (page: number) => void
  label?: string
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize))
  if (pages <= 1 && total <= pageSize) return null
  return (
    <div className="mt-3 flex items-center justify-between text-[13px] text-muted">
      <span className="tabular-nums">
        Page {Math.min(page + 1, pages)} of {pages} · {total} {label}
      </span>
      <div className="flex gap-1">
        <Button size="icon-sm" disabled={page === 0} onClick={() => onPage(page - 1)} aria-label="Previous page">
          <ChevronLeft />
        </Button>
        <Button size="icon-sm" disabled={page + 1 >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
          <ChevronRight />
        </Button>
      </div>
    </div>
  )
}
