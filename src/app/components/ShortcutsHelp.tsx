// The keyboard help sheet: the same SHORTCUTS list the hook installs, grouped
// by scope. Opened with `?` or from the palette footer.

import { useEffect } from 'react'

import { SHORTCUTS } from '../lib/shortcuts'
import { cx } from '../lib/cx'

const SCOPES = ['Global', 'Navigation', 'Records'] as const

export function ShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center bg-fg/25 px-4 backdrop-blur-[2px]" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Keyboard shortcuts" className="w-full max-w-[440px] rounded-dialog bg-surface p-5 shadow-dialog">
        <div className="flex items-baseline justify-between">
          <h2 className="text-[15px] font-semibold tracking-tight">Keyboard shortcuts</h2>
          <button type="button" onClick={onClose} className="text-[12.5px] text-muted hover:text-fg">
            Close
          </button>
        </div>
        {SCOPES.map((scope) => (
          <section key={scope} className="mt-4">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-faint">{scope}</h3>
            <dl className="mt-1.5 flex flex-col gap-1">
              {SHORTCUTS.filter((shortcut) => shortcut.scope === scope).map((shortcut) => (
                <div key={shortcut.id} className={cx('flex items-center justify-between gap-3 rounded-[6px] px-1 py-1')}>
                  <dt className="text-[13px] text-muted">{shortcut.description}</dt>
                  <dd>
                    <kbd className="rounded-[6px] border border-line bg-bg px-1.5 py-0.5 font-sans text-[11px] text-fg">{shortcut.keys}</kbd>
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="mt-4 text-[11.5px] text-faint">Shortcuts stay off while you are typing in a field.</p>
      </div>
    </div>
  )
}
