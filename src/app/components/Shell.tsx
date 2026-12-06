import { useQueryClient } from '@tanstack/react-query'
import { Building2, CheckSquare, ChevronDown, Handshake, LayoutGrid, LogOut, Menu as MenuIcon, Search, Settings, Users, X } from 'lucide-react'
import { Suspense, lazy, useEffect, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'

import { useMe } from '../lib/api'
import { signOutOfApp } from '../lib/auth'
import { cx } from '../lib/cx'
import { useHref } from '../lib/nav'
import { NotificationsBell } from './Automation'
import { Avatar, Button, Menu } from './ui'

// The palette owns its index of every record, so it loads on first open instead
// of on every app start.
const CommandPalette = lazy(() => import('./CommandPalette').then((module) => ({ default: module.CommandPalette })))

const links = [
  { to: '/overview', label: 'Overview', icon: LayoutGrid, end: true },
  { to: '/contacts', label: 'Contacts', icon: Users },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/deals', label: 'Deals', icon: Handshake },
  { to: '/tasks', label: 'Tasks', icon: CheckSquare },
]

const navClass = ({ isActive }: { isActive: boolean }) =>
  cx(
    'flex h-9 items-center gap-2.5 rounded-control px-2.5 text-[13.5px] font-medium transition-colors',
    isActive ? 'bg-surface text-fg shadow-card' : 'text-muted hover:bg-raised/60 hover:text-fg',
  )

export function Shell() {
  const { data: me } = useMe()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [mobileOpen, setMobileOpen] = useState(false)
  const location = useLocation()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const href = useHref()
  const demo = me?.workspace.demoMode === true

  useEffect(() => setMobileOpen(false), [location.pathname])

  const lastG = useRef(0)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
        return
      }
      // Chords only without modifiers and never while somebody is typing.
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return

      const key = e.key.toLowerCase()
      if (key === 'g') {
        lastG.current = Date.now()
        return
      }
      const chord = Date.now() - lastG.current < 900
      lastG.current = 0
      if (!chord) return
      const go: Record<string, string> = { c: '/contacts', d: '/deals', t: '/tasks', o: '/overview' }
      if (go[key]) {
        e.preventDefault()
        navigate(href(go[key]))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, href])

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform)

  const signOut = async () => {
    await signOutOfApp()
    // Nothing from this session may be shown to the next person at the keyboard.
    queryClient.clear()
    navigate('/', { replace: true })
  }

  const sidebar = (
    <div className="flex h-full flex-col px-3 py-3">
      <div className="flex items-center gap-1">
      <Link to={href('/overview')} className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-control px-2 transition-colors hover:bg-raised/50">
        <span className="grid size-7 place-items-center rounded-[9px] bg-fg text-white">
          <svg viewBox="0 0 24 24" className="size-4" fill="currentColor" aria-hidden>
            <circle cx="9" cy="9" r="3.2" />
            <path d="M3.5 19c.8-3.6 3.2-5.5 5.5-5.5s4.7 1.9 5.5 5.5z" />
            <circle cx="17" cy="8" r="2.2" />
            <path d="M14 14.5c.5-2 1.8-3 3-3s2.5 1 3 3z" />
          </svg>
        </span>
        <span className="truncate text-[14px] font-semibold tracking-tight">{me?.workspace.name ?? 'Your Company'}</span>
      </Link>
      {!demo && <NotificationsBell />}
      </div>

      <button
        type="button"
        onClick={() => setPaletteOpen(true)}
        className="mt-3 flex h-9 items-center gap-2 rounded-control border border-line-strong bg-surface px-2.5 text-[13px] text-muted shadow-[0_1px_1px_rgb(20_20_24/0.04)] transition-colors hover:bg-surface-2"
      >
        <Search className="size-4" />
        <span className="flex-1 text-left">Search</span>
        <kbd className="rounded-[6px] border border-line bg-bg px-1.5 py-0.5 font-sans text-[11px] text-faint">{isMac ? '⌘' : 'Ctrl'} K</kbd>
      </button>

      <nav aria-label="Workspace" className="mt-4 flex flex-col gap-0.5">
        {links.map(({ to, label, icon: Icon, end }) => (
          <NavLink key={to} to={href(to)} end={end} className={navClass}>
            <Icon className="size-4" />
            {label}
          </NavLink>
        ))}
      </nav>

      <div className="mt-auto flex flex-col gap-0.5">
        <NavLink to={href('/settings')} className={navClass}>
          <Settings className="size-4" />
          Settings
        </NavLink>

        {demo ? (
          <div className="mt-1 border-t border-line px-1 pt-3">
            <p className="text-[11.5px] leading-snug text-muted">You are browsing a read-only demo.</p>
            <Button variant="primary" size="sm" className="mt-2 w-full" onClick={() => navigate('/auth?mode=signup')}>
              Create free account
            </Button>
          </div>
        ) : (
          me && (
            <div className="mt-1 border-t border-line pt-2">
              <Menu
                align="start"
                trigger={
                  <button
                    type="button"
                    className="flex w-full items-center gap-2.5 rounded-control px-2 py-2 text-left transition-colors hover:bg-raised/60"
                  >
                    <Avatar name={me.user.name ?? me.user.email ?? 'You'} hue={210} src={me.user.picture} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-medium">{me.user.name ?? 'Signed in'}</span>
                      {me.user.email && <span className="block truncate text-[11.5px] text-faint">{me.user.email}</span>}
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-faint" />
                  </button>
                }
                items={[
                  { label: 'Settings', icon: <Settings />, onSelect: () => navigate(href('/settings')) },
                  { label: 'Sign out', icon: <LogOut />, danger: true, onSelect: () => void signOut() },
                ]}
              />
            </div>
          )
        )}
      </div>
    </div>
  )

  return (
    <div className="flex h-full">
      <aside className="hidden w-[236px] shrink-0 lg:block">{sidebar}</aside>

      {/* Mobile top bar */}
      <div className="fixed inset-x-0 top-0 z-30 flex h-12 items-center justify-between border-b border-line bg-bg/90 px-3 backdrop-blur lg:hidden">
        <button type="button" aria-label="Open menu" onClick={() => setMobileOpen(true)} className="grid size-9 place-items-center rounded-control">
          <MenuIcon className="size-5" />
        </button>
        <span className="truncate text-[14px] font-semibold">{me?.workspace.name ?? 'Your Company'}</span>
        <button type="button" aria-label="Search" onClick={() => setPaletteOpen(true)} className="grid size-9 place-items-center rounded-control">
          <Search className="size-5" />
        </button>
      </div>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden" onClick={() => setMobileOpen(false)}>
          <div className="absolute inset-0 bg-fg/20" />
          <aside className="absolute inset-y-0 left-0 w-[280px] bg-bg shadow-dialog" onClick={(e) => e.stopPropagation()}>
            <button type="button" aria-label="Close menu" onClick={() => setMobileOpen(false)} className="absolute right-3 top-3 grid size-9 place-items-center rounded-control">
              <X className="size-5" />
            </button>
            {sidebar}
          </aside>
        </div>
      )}

      <main className="flex min-w-0 flex-1 flex-col pt-12 lg:p-2 lg:pl-0 lg:pt-2">
        {demo && (
          <div className="flex items-center justify-center gap-2 border-b border-line bg-accent-soft px-3 py-2 text-[12.5px] text-accent lg:mb-2 lg:rounded-control lg:border">
            <span className="font-medium">Demo — sign up to edit.</span>
            <Link to="/auth?mode=signup" className="font-semibold underline underline-offset-2">
              Create a free account
            </Link>
          </div>
        )}
        <div className="scrollbar-thin min-h-0 flex-1 overflow-y-auto bg-surface lg:rounded-card lg:border lg:border-line">
          <Outlet />
        </div>
      </main>

      <Suspense fallback={null}>
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </Suspense>
    </div>
  )
}
