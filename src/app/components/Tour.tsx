// First-run tour: five short steps anchored to real UI.
//
// No library: each step names a selector, the tooltip is positioned from
// getBoundingClientRect on every scroll/resize, and the whole thing is a dialog
// with a focus trap, Esc to dismiss and a Skip button. Dismissal is stored
// server-side per person per workspace, so clearing site data does not replay it.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useDismissTour, useTour } from '../lib/showcase-api'
import { Button } from './ui'

interface Step {
  title: string
  body: string
  selector: string
  placement: 'bottom' | 'right' | 'top'
}

const STEPS: Step[] = [
  {
    title: 'Your board',
    body: 'Deals move between stages by drag and drop. Every column shows its count and value.',
    selector: 'a[href$="/deals"]',
    placement: 'right',
  },
  {
    title: 'The command palette',
    body: 'Press ⌘K (Ctrl+K) to search records, run actions and jump back to recent pages.',
    selector: '[data-search-trigger]',
    placement: 'right',
  },
  {
    title: 'Undo a delete',
    body: 'Deleted records wait in the trash for 30 days. Restore them, or remove them for good.',
    selector: 'a[href$="/trash"]',
    placement: 'right',
  },
  {
    title: 'Invite the team',
    body: 'Members get their own sign-in and a role; owners and admins can invite from Settings.',
    selector: 'a[href$="/settings"]',
    placement: 'right',
  },
  {
    title: 'Settings, usage and audit',
    body: 'Free-plan meters, web-to-lead forms, webhooks and the audit log all live in Settings.',
    selector: 'a[href$="/settings"]',
    placement: 'right',
  },
]

interface Rect {
  top: number
  left: number
  width: number
  height: number
}

export function TheTour() {
  const tour = useTour('onboarding')
  const dismiss = useDismissTour('onboarding')
  const [step, setStep] = useState(0)
  const [rect, setRect] = useState<Rect | null>(null)
  const dialog = useRef<HTMLDivElement | null>(null)
  const [open, setOpen] = useState(false)

  // Show once, and only for a workspace that finished onboarding.
  useEffect(() => {
    if (tour.data && !tour.data.dismissed) setOpen(true)
  }, [tour.data])

  const current = STEPS[step]

  useLayoutEffect(() => {
    if (!open || !current) return
    const measure = () => {
      const target = document.querySelector(current.selector)
      if (!target) {
        setRect(null)
        return
      }
      const box = target.getBoundingClientRect()
      setRect({ top: box.top, left: box.left, width: box.width, height: box.height })
    }
    measure()
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('scroll', measure, true)
    }
  }, [open, current])

  // Esc dismisses; focus moves into the dialog and stays there.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        void close()
      }
      if (event.key === 'Tab' && dialog.current) {
        const focusable = dialog.current.querySelectorAll<HTMLElement>('button, [href], input, [tabindex]:not([tabindex="-1"])')
        if (!focusable.length) return
        const first = focusable[0]
        const last = focusable[focusable.length - 1]
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    document.addEventListener('keydown', onKeyDown)
    dialog.current?.querySelector<HTMLElement>('button')?.focus()
    return () => document.removeEventListener('keydown', onKeyDown)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  async function close() {
    setOpen(false)
    await dismiss.mutateAsync().catch(() => undefined)
  }

  if (!open || !current) return null

  const position = rect
    ? current.placement === 'right'
      ? { top: Math.max(12, rect.top + rect.height / 2 - 80), left: rect.left + rect.width + 12 }
      : current.placement === 'bottom'
        ? { top: rect.top + rect.height + 12, left: rect.left }
        : { top: Math.max(12, rect.top - 168), left: rect.left }
    : { top: window.innerHeight / 2 - 80, left: Math.max(12, window.innerWidth / 2 - 160) }

  return (
    <div className="fixed inset-0 z-[60]" role="presentation">
      <div className="absolute inset-0 bg-fg/25" onMouseDown={() => void close()} />
      {rect && (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-control ring-2 ring-accent"
          style={{ top: rect.top - 4, left: rect.left - 4, width: rect.width + 8, height: rect.height + 8 }}
        />
      )}
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-label={`Tour step ${step + 1} of ${STEPS.length}: ${current.title}`}
        className="absolute w-[320px] rounded-card border border-line bg-surface p-4 shadow-dialog"
        style={{ top: position.top, left: Math.min(position.left, window.innerWidth - 336) }}
      >
        <p className="text-[11px] font-medium uppercase tracking-wide text-faint">
          Step {step + 1} of {STEPS.length}
        </p>
        <h2 className="mt-1 text-[15px] font-semibold tracking-tight">{current.title}</h2>
        <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{current.body}</p>
        <div className="mt-4 flex items-center justify-between">
          <button type="button" onClick={() => void close()} className="text-[12.5px] text-muted hover:text-fg">
            Skip tour
          </button>
          <div className="flex items-center gap-1.5">
            {step > 0 && (
              <Button size="sm" variant="ghost" onClick={() => setStep(step - 1)}>
                Back
              </Button>
            )}
            {step < STEPS.length - 1 ? (
              <Button size="sm" variant="primary" onClick={() => setStep(step + 1)}>
                Next
              </Button>
            ) : (
              <Button size="sm" variant="primary" onClick={() => void close()}>
                Done
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
