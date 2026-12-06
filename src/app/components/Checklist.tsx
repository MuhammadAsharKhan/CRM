import { Check, Sparkles, X } from 'lucide-react'
import { Link } from 'react-router'

import { useChecklist, useDismissChecklist, useMe } from '../lib/api'
import { cx } from '../lib/cx'
import { useHref } from '../lib/nav'
import { Skeleton } from './ui'

/**
 * The getting-started card. Each step comes back done or not from the server, so
 * it tracks real data instead of clicks; dismissing it persists on the workspace
 * and the card never returns.
 */
export function GettingStarted() {
  const me = useMe()
  const checklist = useChecklist()
  const dismiss = useDismissChecklist()
  const href = useHref()

  if (me.data?.workspace.demoMode) return null
  if (checklist.isLoading) return <Skeleton className="mt-6 h-[188px] rounded-card" />
  if (!checklist.data || checklist.data.dismissed || checklist.data.completed) return null

  const { items } = checklist.data
  const done = items.filter((item) => item.done).length
  const next = items.find((item) => !item.done)

  return (
    <section className="mt-6 rounded-card border border-line bg-surface p-4 shadow-card sm:p-5" aria-labelledby="getting-started">
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <span className="grid size-9 shrink-0 place-items-center rounded-tile bg-accent-soft text-accent">
            <Sparkles className="size-4" aria-hidden />
          </span>
          <div>
            <h2 id="getting-started" className="text-[14px] font-semibold">
              Get your workspace going
            </h2>
            <p className="mt-0.5 text-[12.5px] text-muted">
              {done} of {items.length} done
              {next && (
                <>
                  {' · '}
                  next: <span className="text-fg">{next.label.toLowerCase()}</span>
                </>
              )}
            </p>
          </div>
        </div>
        <button
          type="button"
          aria-label="Dismiss getting started"
          onClick={() => dismiss.mutate(undefined)}
          disabled={dismiss.isPending}
          className="grid size-8 shrink-0 place-items-center rounded-control text-faint transition-colors hover:bg-surface-2 hover:text-fg"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="mt-3 h-1 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Setup progress" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
        <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${(done / items.length) * 100}%` }} />
      </div>

      <ul className="mt-3 grid gap-1.5 sm:grid-cols-2">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              to={href(item.href)}
              className={cx(
                'flex h-9 items-center gap-2.5 rounded-control px-2 text-[13px] transition-colors hover:bg-surface-2',
                item.done ? 'text-faint line-through decoration-line-strong' : 'text-fg',
              )}
            >
              <span
                className={cx(
                  'grid size-4.5 shrink-0 place-items-center rounded-full border',
                  item.done ? 'border-success bg-success text-white' : 'border-line-strong bg-surface',
                )}
                aria-hidden
              >
                {item.done && <Check className="size-3" strokeWidth={3} />}
              </span>
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
