// ⌘K palette with three modes: Search (records), Actions (the registry) and
// Recent (localStorage). One list, one keyboard model: ↑↓ move, ↵ runs, esc
// closes, Tab cycles mode.

import { AnimatePresence, motion } from 'motion/react'
import { CornerDownLeft, Handshake, Search, Sparkles } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { actionsFor, fuzzyScore, type AppAction, type ActionContext } from '../lib/actions'
import { useMe, useMembers, useSearch } from '../lib/api'
import { cx } from '../lib/cx'
import { moneyCompact } from '../lib/format'
import { useHref } from '../lib/nav'
import { loadRecents, pushRecent, type RecentEntry } from '../lib/recents'
import { Avatar, CompanyMark } from './ui'

type Mode = 'search' | 'actions' | 'recent'

type Item = {
  key: string
  label: string
  detail?: string
  icon: React.ReactNode
  run: () => void
  recent?: Omit<RecentEntry, 'at'>
}

const MODES: { id: Mode; label: string }[] = [
  { id: 'search', label: 'Search' },
  { id: 'actions', label: 'Actions' },
  { id: 'recent', label: 'Recent' },
]

const actionIcon = (group: AppAction['group']) =>
  group === 'Create' ? (
    <Sparkles className="size-4 text-muted" />
  ) : group === 'Export' ? (
    <span className="grid size-6 place-items-center rounded-[8px] bg-surface-2 text-[11px] font-semibold text-muted">CSV</span>
  ) : (
    <CornerDownLeft className="size-4 text-muted" />
  )

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState('')
  const [mode, setMode] = useState<Mode>('actions')
  const [active, setActive] = useState(0)
  const [recentTick, setRecentTick] = useState(0)
  const navigate = useNavigate()
  const href = useHref()
  const location = useLocation()
  const { data: search, isFetching } = useSearch(q)
  const { data: members } = useMembers()
  const { data: me } = useMe()

  useEffect(() => {
    if (open) {
      setQ('')
      setActive(0)
      setMode('actions')
      setRecentTick((tick) => tick + 1)
    }
  }, [open])

  const context: ActionContext = useMemo(
    () => ({
      path: location.pathname.replace(/^\/demo/, ''),
      navigate,
      href,
      demo: me?.workspace.demoMode === true,
      members: (members?.items ?? []).filter((member) => member.role !== 'viewer').map((member) => ({ id: member.id, name: member.name })),
    }),
    [location.pathname, navigate, href, me?.workspace.demoMode, members],
  )

  const actions = useMemo(() => actionsFor(context), [context])

  const items = useMemo<Item[]>(() => {
    if (mode === 'actions') {
      return actions
        .map((action) => ({ action, score: fuzzyScore(q, `${action.label} ${action.keywords ?? ''}`) }))
        .filter((entry) => entry.score >= 0)
        .sort((a, b) => b.score - a.score)
        .map(({ action }) => ({
          key: action.id,
          label: action.label,
          detail: action.group,
          icon: actionIcon(action.group),
          run: () => action.run(context),
        }))
    }
    if (mode === 'recent') {
      // recentTick is a dependency so a new entry appears without reopening.
      void recentTick
      return loadRecents()
        .filter((entry) => fuzzyScore(q, entry.label) >= 0)
        .map((entry) => ({
          key: `recent-${entry.id}`,
          label: entry.label,
          detail: entry.hint,
          icon: <CornerDownLeft className="size-4 text-muted" />,
          run: () => navigate(href(entry.to)),
          recent: { id: entry.id, label: entry.label, hint: entry.hint, to: entry.to },
        }))
    }
    if (!search) return []
    const records: Item[] = [
      ...search.contacts.map((contact) => ({
        key: `c-${contact.id}`,
        label: contact.name,
        detail: contact.email ?? undefined,
        icon: <Avatar name={contact.name} hue={contact.hue} size={24} />,
        run: () => navigate(href(`/contacts/${contact.id}`)),
        recent: { id: `contact-${contact.id}`, label: contact.name, hint: contact.email ?? undefined, to: `/contacts/${contact.id}` },
      })),
      ...search.companies.map((company) => ({
        key: `co-${company.id}`,
        label: company.name,
        detail: company.domain ?? undefined,
        icon: <CompanyMark name={company.name} hue={company.hue} size={24} />,
        run: () => navigate(href(`/companies/${company.id}`)),
        recent: { id: `company-${company.id}`, label: company.name, hint: company.domain ?? undefined, to: `/companies/${company.id}` },
      })),
      ...search.deals.map((deal) => ({
        key: `d-${deal.id}`,
        label: deal.title,
        detail: moneyCompact(deal.value),
        icon: (
          <span className="grid size-6 place-items-center rounded-[8px] bg-surface-2 text-muted">
            <Handshake className="size-3.5" />
          </span>
        ),
        run: () => navigate(href(`/deals?deal=${deal.id}`)),
        recent: { id: `deal-${deal.id}`, label: deal.title, hint: moneyCompact(deal.value), to: `/deals?deal=${deal.id}` },
      })),
    ]
    return records
  }, [mode, actions, q, search, navigate, href, context, recentTick])

  useEffect(() => setActive(0), [q, mode, items.length])

  function go(item: Item | undefined) {
    if (!item) return
    if (item.recent) pushRecent(item.recent)
    onClose()
    item.run()
  }

  const placeholder = mode === 'search' ? 'Search contacts, companies and deals' : mode === 'actions' ? 'Run a command…' : 'Jump back to something…'

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-start justify-center bg-fg/25 px-4 pt-[12vh] backdrop-blur-[2px]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          onMouseDown={(event) => event.target === event.currentTarget && onClose()}
        >
          <motion.div
            role="dialog"
            aria-label="Command palette"
            className="w-full max-w-[560px] overflow-hidden rounded-dialog bg-surface shadow-dialog"
            initial={{ opacity: 0, y: -8, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.98 }}
            transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="flex h-12 items-center gap-3 border-b border-line px-4">
              <Search className="size-4 text-faint" />
              <input
                autoFocus
                value={q}
                onChange={(event) => setQ(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'ArrowDown') {
                    event.preventDefault()
                    setActive((current) => Math.min(current + 1, items.length - 1))
                  }
                  if (event.key === 'ArrowUp') {
                    event.preventDefault()
                    setActive((current) => Math.max(current - 1, 0))
                  }
                  if (event.key === 'Tab') {
                    event.preventDefault()
                    const index = MODES.findIndex((entry) => entry.id === mode)
                    setMode(MODES[(index + (event.shiftKey ? MODES.length - 1 : 1)) % MODES.length].id)
                  }
                  if (event.key === 'Enter') go(items[active])
                  if (event.key === 'Escape') onClose()
                }}
                placeholder={placeholder}
                className="h-full flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
                aria-label={placeholder}
              />
              <kbd className="rounded-[6px] border border-line bg-bg px-1.5 py-0.5 text-[10.5px] text-faint">esc</kbd>
            </div>

            <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
              {MODES.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => setMode(entry.id)}
                  className={cx(
                    'h-7 rounded-tile px-2 text-[12px] font-medium transition-colors',
                    mode === entry.id ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg',
                  )}
                  aria-pressed={mode === entry.id}
                >
                  {entry.label}
                </button>
              ))}
              <span className="ml-auto pr-1 text-[11px] text-faint">
                {mode === 'search' && isFetching ? 'searching…' : `${items.length} ${items.length === 1 ? 'result' : 'results'}`}
              </span>
            </div>

            <ul className="max-h-[50vh] overflow-y-auto p-1.5">
              {items.length === 0 && (
                <li className="px-3 py-8 text-center text-[13.5px] text-muted">
                  {mode === 'recent' ? 'Nothing here yet — open a record and it will show up.' : `Nothing matches “${q}”`}
                </li>
              )}
              {items.map((item, index) => (
                <li key={item.key}>
                  <button
                    type="button"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => go(item)}
                    className={cx('flex h-10 w-full items-center gap-3 rounded-control px-2.5 text-left', index === active && 'bg-surface-2')}
                  >
                    {item.icon}
                    <span className="min-w-0 flex-1 truncate text-[13.5px]">{item.label}</span>
                    {item.detail && <span className="max-w-[45%] truncate text-[12px] text-faint">{item.detail}</span>}
                  </button>
                </li>
              ))}
            </ul>

            <div className="flex items-center justify-between border-t border-line px-3 py-1.5 text-[11px] text-faint">
              <span>↑↓ move · ↵ run · tab switch</span>
              {mode === 'search' && q.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    onClose()
                    navigate(href(`/search?q=${encodeURIComponent(q)}`))
                  }}
                  className="font-medium text-muted hover:text-fg"
                >
                  View all results
                </button>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
