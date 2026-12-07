// Recently opened records and commands, kept in localStorage.
//
// The key is namespaced with the product name so it can never collide with
// another app on the same origin, and it is capped at eight entries: a recents
// list longer than that stops being recent.

export interface RecentEntry {
  id: string
  label: string
  hint?: string
  to: string
  at: number
}

export const RECENTS_KEY = 'trellis:recent'
const MAX_RECENTS = 8

/**
 * One-time key migration from the product's previous name, so an upgrade does
 * not silently drop somebody's recents. Safe to run on every boot: it only
 * copies a key that exists.
 */
export function migrateLegacyStorage(): void {
  if (typeof window === 'undefined') return
  for (const suffix of ['recent', 'theme', 'sidebar']) {
    const legacy = `folio:${suffix}`
    const current = `trellis:${suffix}`
    try {
      const value = window.localStorage.getItem(legacy)
      if (value !== null && window.localStorage.getItem(current) === null) window.localStorage.setItem(current, value)
      if (value !== null) window.localStorage.removeItem(legacy)
    } catch {
      /* private mode or a full quota: recents simply start empty */
    }
  }
}

export function loadRecents(): RecentEntry[] {
  if (typeof window === 'undefined') return []
  try {
    const raw = window.localStorage.getItem(RECENTS_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((entry): entry is RecentEntry => Boolean(entry) && typeof (entry as RecentEntry).id === 'string' && typeof (entry as RecentEntry).to === 'string')
      .slice(0, MAX_RECENTS)
  } catch {
    return []
  }
}

/** Puts an entry first, de-duplicated by id, and caps the list. */
export function pushRecent(entry: Omit<RecentEntry, 'at'>): RecentEntry[] {
  const next = [{ ...entry, at: Date.now() }, ...loadRecents().filter((existing) => existing.id !== entry.id)].slice(0, MAX_RECENTS)
  try {
    window.localStorage.setItem(RECENTS_KEY, JSON.stringify(next))
  } catch {
    /* a full quota must not break the navigation that just happened */
  }
  return next
}
