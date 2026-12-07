import { motion } from 'motion/react'
import { useId, useState } from 'react'

import { cx } from '../lib/cx'
import { moneyCompact } from '../lib/format'

// Small SVG charts: no dependency, crisp at any size, easy to restyle.

export function AreaChart({ data, height = 220, className }: { data: { label: string; value: number }[]; height?: number; className?: string }) {
  const gradientId = useId()
  const [hover, setHover] = useState<number | null>(null)
  const w = 600
  const h = height
  const padX = 8
  const padTop = 16
  const padBottom = 28
  const max = Math.max(1, ...data.map((d) => d.value)) * 1.15
  const step = data.length > 1 ? (w - padX * 2) / (data.length - 1) : 0
  const points = data.map((d, i) => ({
    x: padX + i * step,
    y: padTop + (h - padTop - padBottom) * (1 - d.value / max),
  }))
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ')
  const area = `${line} L${points[points.length - 1]?.x ?? 0},${h - padBottom} L${padX},${h - padBottom} Z`
  const ticks = [0.25, 0.5, 0.75, 1]
  return (
    <div className={cx('relative', className)}>
      <svg viewBox={`0 0 ${w} ${h}`} className="h-auto w-full" preserveAspectRatio="none" onMouseLeave={() => setHover(null)}>
        <defs>
          <linearGradient id={gradientId} x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--color-accent)" stopOpacity="0.22" />
            <stop offset="1" stopColor="var(--color-accent)" stopOpacity="0" />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <line
            key={t}
            x1={padX}
            x2={w - padX}
            y1={padTop + (h - padTop - padBottom) * (1 - t)}
            y2={padTop + (h - padTop - padBottom) * (1 - t)}
            stroke="var(--color-line)"
            strokeDasharray="2 4"
          />
        ))}
        <motion.path d={area} fill={`url(#${gradientId})`} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.8, delay: 0.3 }} />
        <motion.path
          d={line}
          fill="none"
          stroke="var(--color-accent)"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 1.1, ease: 'easeInOut' }}
        />
        {points.map((p, i) => (
          <g key={i}>
            <rect
              x={p.x - step / 2}
              y={0}
              width={step || w}
              height={h - padBottom}
              fill="transparent"
              onMouseEnter={() => setHover(i)}
            />
            {hover === i && (
              <>
                <line x1={p.x} x2={p.x} y1={padTop} y2={h - padBottom} stroke="var(--color-line-strong)" />
                <circle cx={p.x} cy={p.y} r="5" fill="var(--color-surface)" stroke="var(--color-accent)" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
              </>
            )}
          </g>
        ))}
        {data.map((d, i) => (
          <text key={d.label} x={points[i].x} y={h - 8} textAnchor={i === 0 ? 'start' : i === data.length - 1 ? 'end' : 'middle'} fontSize="12" fill="var(--color-faint)">
            {d.label}
          </text>
        ))}
      </svg>
      {hover !== null && (
        <div
          className="pointer-events-none absolute -top-1 -translate-x-1/2 rounded-tile bg-fg px-2.5 py-1.5 text-[12px] font-medium text-white shadow-pop"
          style={{ left: `${(points[hover].x / w) * 100}%` }}
        >
          {moneyCompact(data[hover].value)}
        </div>
      )}
    </div>
  )
}

export function StageBars({ data }: { data: { label: string; value: number; count: number; tone: string }[] }) {
  const max = Math.max(1, ...data.map((d) => d.value))
  return (
    <ul className="flex flex-col gap-3.5">
      {data.map((d, i) => (
        <li key={d.label} className="grid grid-cols-[88px_1fr_auto] items-center gap-3 text-[13px]">
          <span className="text-muted">{d.label}</span>
          <span className="h-2 overflow-hidden rounded-[4px] bg-surface-2">
            <motion.span
              className="block h-full rounded-[4px]"
              style={{ background: d.tone }}
              initial={{ width: 0 }}
              animate={{ width: `${(d.value / max) * 100}%` }}
              transition={{ duration: 0.8, delay: i * 0.05, ease: [0.22, 1, 0.36, 1] }}
            />
          </span>
          <span className="w-[72px] text-right tabular-nums">
            <span className="font-medium">{moneyCompact(d.value)}</span>
            <span className="ml-1 text-faint">{d.count}</span>
          </span>
        </li>
      ))}
    </ul>
  )
}

// --- Showcase charts ---------------------------------------------------------
//
// One shape for every chart's non-data states: a skeleton while loading, the
// retryable error, or an empty sentence. A chart that has no data says so
// instead of drawing an empty frame.

export type ChartState = { loading?: boolean; error?: { message: string } | null; onRetry?: () => void }
const DAY_MS = 86_400_000

function ChartFrame({ label, summary, loading, error, onRetry, empty, children }: ChartState & { label: string; summary: string; empty: boolean; children: React.ReactNode }) {
  if (loading) {
    return (
      <div className="space-y-2" role="status" aria-label={`Loading ${label.toLowerCase()}`}>
        <div className="h-4 w-32 animate-pulse rounded bg-raised/70" />
        <div className="h-[130px] animate-pulse rounded-card bg-raised/50" />
      </div>
    )
  }
  if (error) {
    return (
      <div className="rounded-control border border-line px-3 py-4 text-[12.5px] text-danger">
        {error.message}
        {onRetry && (
          <button type="button" onClick={onRetry} className="ml-2 font-medium underline underline-offset-2">
            Retry
          </button>
        )}
      </div>
    )
  }
  if (empty) return <p className="py-6 text-center text-[12.5px] text-muted">Nothing recorded yet — this fills in as you work.</p>
  return (
    <div role="img" aria-label={`${label}: ${summary}`}>
      {children}
    </div>
  )
}

/**
 * 52 weeks × 7 days of activity, one cell per day. The grid always ends today
 * and is padded back to a Sunday, so columns are real calendar weeks.
 */
export function ActivityHeatmap({
  days,
  windowDays = 371,
  className,
  ...state
}: { days: { date: string; count: number }[]; windowDays?: number; className?: string } & ChartState) {
  const byDate = new Map(days.map((day) => [day.date, day.count]))
  const max = days.reduce((best, day) => Math.max(best, day.count), 0)
  const total = days.reduce((sum, day) => sum + day.count, 0)
  const today = new Date()
  today.setUTCHours(0, 0, 0, 0)
  const end = today.getTime()
  const start = end - (windowDays - 1) * DAY_MS
  // Pad so the first column starts on a Sunday.
  const pad = new Date(start).getUTCDay()
  const first = start - pad * DAY_MS
  const columns = Math.ceil((end - first) / DAY_MS / 7) + 1
  const cell = 11
  const gap = 2
  const width = columns * (cell + gap)
  const height = 7 * (cell + gap)
  const tone = (count: number) => {
    if (!count) return 'fill-line/60'
    const ratio = max ? count / max : 0
    if (ratio > 0.75) return 'fill-accent'
    if (ratio > 0.5) return 'fill-accent/75'
    if (ratio > 0.25) return 'fill-accent/50'
    return 'fill-accent/30'
  }

  return (
    <ChartFrame label="Activity heatmap" summary={`${total} activities over ${windowDays} days`} empty={total === 0} {...state}>
      <svg viewBox={`0 0 ${width} ${height}`} className={cx('h-[120px] w-full', className)} preserveAspectRatio="xMinYMin meet" aria-hidden>
        {Array.from({ length: columns * 7 }).map((_, index) => {
          const date = new Date(first + index * DAY_MS)
          if (date.getTime() > end) return null
          const key = date.toISOString().slice(0, 10)
          const count = byDate.get(key) ?? 0
          const column = Math.floor(index / 7)
          const row = index % 7
          return (
            <rect
              key={key}
              x={column * (cell + gap)}
              y={row * (cell + gap)}
              width={cell}
              height={cell}
              rx={2.5}
              className={tone(count)}
            >
              <title>{`${key}: ${count} ${count === 1 ? 'activity' : 'activities'}`}</title>
            </rect>
          )
        })}
      </svg>
      <p className="mt-1 text-[11.5px] text-faint">
        {total} activities in the last {windowDays} days
      </p>
    </ChartFrame>
  )
}

/** Horizontal bars per pipeline stage; click a bar to filter the board. */
export function PipelineFunnel({
  items,
  onSelect,
  className,
  ...state
}: {
  items: { key: string; label: string; count: number; value: number }[]
  onSelect?: (key: string) => void
  className?: string
} & ChartState) {
  const max = items.reduce((best, item) => Math.max(best, item.count), 0)
  const total = items.reduce((sum, item) => sum + item.count, 0)
  const totalValue = items.reduce((sum, item) => sum + item.value, 0)

  return (
    <ChartFrame label="Pipeline funnel" summary={`${total} deals worth ${moneyCompact(totalValue)} across ${items.length} stages`} empty={total === 0} {...state}>
      <ul className={cx('flex flex-col gap-1.5', className)}>
        {items.map((item) => {
          const width = max ? Math.max(4, Math.round((item.count / max) * 100)) : 0
          const Row = onSelect ? 'button' : 'div'
          return (
            <li key={item.key}>
              <Row
                {...(onSelect ? { type: 'button' as const, onClick: () => onSelect(item.key) } : {})}
                className={cx(
                  'group flex w-full items-center gap-3 rounded-[6px] px-1 py-1 text-left',
                  onSelect && 'hover:bg-surface-2',
                )}
              >
                <span className="w-[92px] shrink-0 truncate text-[12px] text-muted">{item.label}</span>
                <span className="relative h-[18px] min-w-0 flex-1 overflow-hidden rounded-[4px] bg-surface-2">
                  <span className="absolute inset-y-0 left-0 rounded-[4px] bg-accent/25 group-hover:bg-accent/35" style={{ width: `${width}%` }} />
                </span>
                <span className="w-9 shrink-0 text-right text-[12px] tabular-nums">{item.count}</span>
                <span className="w-[70px] shrink-0 text-right text-[11.5px] tabular-nums text-faint">{moneyCompact(item.value)}</span>
              </Row>
            </li>
          )
        })}
      </ul>
    </ChartFrame>
  )
}

/** Monthly cohorts × 8 retention weeks, shaded by share of the cohort. */
export function CohortChart({
  cohorts,
  weeks = 8,
  className,
  ...state
}: {
  cohorts: { cohort: string; size: number; weeks: { week: number; active: number; percent: number }[] }[]
  weeks?: number
  className?: string
} & ChartState) {
  const empty = cohorts.length === 0 || cohorts.every((row) => row.size === 0)
  return (
    <ChartFrame
      label="Cohort retention"
      summary={empty ? 'no cohorts' : cohorts.map((row) => `${row.cohort}: ${row.size} contacts`).join(', ')}
      empty={empty}
      {...state}
    >
      <div className={cx('overflow-x-auto', className)}>
        <table className="w-full border-separate border-spacing-0.5 text-[11.5px]">
          <thead>
            <tr>
              <th className="pr-2 text-left font-normal text-faint">Cohort</th>
              <th className="pr-2 text-right font-normal text-faint">Size</th>
              {Array.from({ length: weeks }).map((_, week) => (
                <th key={week} className="px-1 text-center font-normal text-faint">
                  w{week}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cohorts.map((row) => (
              <tr key={row.cohort}>
                <td className="whitespace-nowrap pr-2 text-muted">{row.cohort}</td>
                <td className="pr-2 text-right tabular-nums">{row.size}</td>
                {Array.from({ length: weeks }).map((_, week) => {
                  const cell = row.weeks[week]
                  const percent = cell?.percent ?? 0
                  const opacity = percent === 0 ? 0 : Math.max(0.12, percent / 100)
                  return (
                    <td key={week} className="p-0">
                      <div
                        className="grid h-6 min-w-[26px] place-items-center rounded-[4px] bg-accent"
                        style={{ opacity }}
                        title={`${row.cohort} · week ${week}: ${cell?.active ?? 0} of ${row.size} active`}
                      >
                        <span className={cx('text-[10.5px] tabular-nums', opacity > 0.5 ? 'text-white' : 'text-fg')}>
                          {percent ? `${percent}%` : ''}
                        </span>
                      </div>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </ChartFrame>
  )
}
