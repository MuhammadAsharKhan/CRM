// The keyboard map, in one place.
//
// One hook installs every binding; the help sheet renders the same list, so a
// shortcut cannot exist without being documented. Typing is sacred: nothing
// fires while focus is in an input, textarea, select or contenteditable.

import { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'

import { useHref } from './nav'

export interface ShortcutSpec {
  id: string
  keys: string
  scope: 'Global' | 'Navigation' | 'Records'
  description: string
}

export const SHORTCUTS: ShortcutSpec[] = [
  { id: 'palette', keys: '⌘ K', scope: 'Global', description: 'Open the command palette' },
  { id: 'help', keys: '?', scope: 'Global', description: 'Show this list' },
  { id: 'search', keys: '/', scope: 'Global', description: 'Focus search' },
  { id: 'contacts', keys: 'g c', scope: 'Navigation', description: 'Go to contacts' },
  { id: 'companies', keys: 'g o', scope: 'Navigation', description: 'Go to companies' },
  { id: 'deals', keys: 'g d', scope: 'Navigation', description: 'Go to deals' },
  { id: 'tasks', keys: 'g t', scope: 'Navigation', description: 'Go to tasks' },
  { id: 'settings', keys: 'g s', scope: 'Navigation', description: 'Go to settings' },
  { id: 'new', keys: 'n', scope: 'Records', description: 'New record on this page' },
  { id: 'edit', keys: 'e', scope: 'Records', description: 'Edit the open record' },
]

/** True when a keystroke belongs to whatever the person is typing into. */
export function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null
  if (!element) return false
  if (element.isContentEditable) return true
  return ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName)
}

/**
 * Installs the global shortcuts. `n` and `e` are context actions: they are
 * delivered as window events (`trellis:new`, `trellis:edit`) so the page that
 * owns the dialog decides what "new" means there.
 */
export function useShortcuts(options: { onHelp: () => void; onPalette: () => void }) {
  const navigate = useNavigate()
  const href = useHref()
  const { pathname } = useLocation()
  const chord = useRef(0)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        options.onPalette()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (isTypingTarget(event.target)) return

      const key = event.key.toLowerCase()
      if (event.key === '?') {
        event.preventDefault()
        options.onHelp()
        return
      }
      if (event.key === '/') {
        event.preventDefault()
        const trigger = document.querySelector<HTMLElement>('[data-search-trigger]')
        trigger?.click()
        return
      }
      if (key === 'g') {
        chord.current = Date.now()
        return
      }
      if (Date.now() - chord.current < 900) {
        chord.current = 0
        const routes: Record<string, string> = { c: '/contacts', o: '/companies', d: '/deals', t: '/tasks', s: '/settings' }
        if (routes[key]) {
          event.preventDefault()
          navigate(href(routes[key]))
          return
        }
      }
      if (key === 'n') {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent('trellis:new'))
        return
      }
      if (key === 'e') {
        event.preventDefault()
        window.dispatchEvent(new CustomEvent('trellis:edit'))
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [navigate, href, options, pathname])
}
