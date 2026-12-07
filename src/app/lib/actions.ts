// The one registry of things the app can do from anywhere.
//
// The command palette, the shortscut hook and (later) any menu all read this
// list, so a command exists once. Context decides the order: on the board the
// deal action is first, on a contact the logging actions are first.

import { exportCsv } from './api'

export type ActionGroup = 'Create' | 'Go to' | 'Export' | 'Members'

export interface AppAction {
  id: string
  label: string
  group: ActionGroup
  /** Words that also match, so "new person" finds Create contact. */
  keywords?: string
  run: (context: ActionContext) => void
}

export interface ActionContext {
  path: string
  navigate: (to: string) => void
  href: (path: string) => string
  demo: boolean
  members: { id: string; name: string }[]
}

/** Downloads a CSV blob through the browser without a second API client. */
async function download(entity: 'contacts' | 'companies' | 'deals') {
  const blob = await exportCsv(entity)
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${entity}.csv`
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

/** The list a path is looking at, if it is a list page. */
function listEntity(path: string): 'contacts' | 'companies' | 'deals' | null {
  if (path.startsWith('/contacts') && path === '/contacts') return 'contacts'
  if (path === '/companies') return 'companies'
  if (path === '/deals') return 'deals'
  return null
}

export function actionsFor(context: ActionContext): AppAction[] {
  const { href, navigate, path, demo, members } = context
  const entity = listEntity(path)
  const onContact = /^\/contacts\/[^/]+$/.test(path)
  const onDeal = path === '/deals'

  const actions: AppAction[] = [
    {
      id: 'create-contact',
      label: 'Create contact',
      group: 'Create',
      keywords: 'new person people add',
      run: () => navigate(href('/contacts?new=1')),
    },
    {
      id: 'create-deal',
      label: 'Create deal',
      group: 'Create',
      keywords: 'new opportunity pipeline',
      run: () => navigate(href('/deals?new=1')),
    },
    {
      id: 'create-task',
      label: 'Create task',
      group: 'Create',
      keywords: 'todo reminder follow up',
      run: () => navigate(href('/tasks?new=1')),
    },
    {
      id: 'log-note',
      label: 'Log note',
      group: 'Create',
      keywords: 'activity note memo',
      run: () => {
        if (onContact) window.dispatchEvent(new CustomEvent('trellis:log', { detail: { kind: 'note' } }))
        else navigate(href('/contacts'))
      },
    },
    {
      id: 'log-call',
      label: 'Log call',
      group: 'Create',
      keywords: 'activity phone dial',
      run: () => {
        if (onContact) window.dispatchEvent(new CustomEvent('trellis:log', { detail: { kind: 'call' } }))
        else navigate(href('/contacts'))
      },
    },
    { id: 'go-overview', label: 'Go to Overview', group: 'Go to', keywords: 'home dashboard', run: () => navigate(href('/overview')) },
    { id: 'go-contacts', label: 'Go to Contacts', group: 'Go to', keywords: 'people', run: () => navigate(href('/contacts')) },
    { id: 'go-companies', label: 'Go to Companies', group: 'Go to', keywords: 'accounts organisations', run: () => navigate(href('/companies')) },
    { id: 'go-deals', label: 'Go to Deals', group: 'Go to', keywords: 'board pipeline', run: () => navigate(href('/deals')) },
    { id: 'go-tasks', label: 'Go to Tasks', group: 'Go to', keywords: 'todo', run: () => navigate(href('/tasks')) },
    { id: 'go-trash', label: 'Open Trash', group: 'Go to', keywords: 'deleted restore bin', run: () => navigate(href('/trash')) },
    {
      id: 'open-settings',
      label: 'Open Settings',
      group: 'Go to',
      keywords: 'preferences workspace members usage',
      run: () => navigate(href('/settings')),
    },
    ...members.map<AppAction>((member) => ({
      id: `member-${member.id}`,
      label: `Go to ${member.name}`,
      group: 'Members',
      keywords: 'assignee person team',
      run: () => navigate(href(`/contacts?assignee=${encodeURIComponent(member.id)}`)),
    })),
  ]

  if (entity) {
    actions.push({
      id: `export-${entity}`,
      label: `Export ${entity} as CSV`,
      group: 'Export',
      keywords: 'download csv spreadsheet current list',
      run: () => void download(entity),
    })
  }

  // Mutations are impossible in the demo, so those actions are not offered.
  const available = demo ? actions.filter((action) => action.group === 'Go to' || action.group === 'Export') : actions

  // Context order: board → deal first, contact detail → logging first.
  const rank = (action: AppAction): number => {
    if (onDeal && action.id === 'create-deal') return 0
    if (onContact && action.id === 'log-note') return 0
    if (onContact && action.id === 'log-call') return 1
    if (entity && action.id === `export-${entity}`) return 2
    return 3
  }
  return available
    .map((action, index) => ({ action, index, score: rank(action) }))
    .sort((a, b) => a.score - b.score || a.index - b.index)
    .map((entry) => entry.action)
}

/**
 * Subsequence score for the palette: every query character must appear in order.
 * Earlier, tighter matches score higher; no match is -1.
 */
export function fuzzyScore(query: string, text: string): number {
  const needle = query.trim().toLowerCase()
  if (!needle) return 0
  const haystack = text.toLowerCase()
  let position = -1
  let score = 0
  let gaps = 0
  for (const character of needle) {
    const next = haystack.indexOf(character, position + 1)
    if (next === -1) return -1
    if (position >= 0) gaps += next - position - 1
    score += next === 0 || haystack[next - 1] === ' ' ? 3 : 1
    position = next
  }
  return score - gaps
}
