import type { ErrorReport } from '../../shared/observability'

const MAX_PER_SESSION = 5
let sent = 0
const seen = new Set<string>()

/**
 * Frontend half of the reporting seam. The default sink is this Worker's
 * `/api/client-errors`, which redacts and logs; replace `send` to point at any
 * other provider without touching call sites.
 */
async function send(report: ErrorReport): Promise<void> {
  await fetch('/api/client-errors', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(report),
    keepalive: true,
  })
}

export async function reportClientError(report: Omit<ErrorReport, 'source'>): Promise<void> {
  const signature = `${report.message}|${report.stack?.slice(0, 160) ?? ''}`
  if (seen.has(signature) || sent >= MAX_PER_SESSION) return
  seen.add(signature)
  sent += 1
  try {
    await send({
      ...report,
      source: 'client',
      route: report.route ?? (typeof location === 'undefined' ? undefined : location.pathname),
      stack: report.stack?.slice(0, 4000),
      message: report.message.slice(0, 2000),
    })
  } catch {
    // Reporting must never break the app.
  }
}

/** Installs global handlers once, from the app entry point. */
export function installErrorReporting(): void {
  if (typeof window === 'undefined') return

  window.addEventListener('error', (event) => {
    void reportClientError({
      message: event.message || 'Unknown error',
      stack: event.error instanceof Error ? event.error.stack : undefined,
      level: 'error',
    })
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason
    if (reason instanceof Error && reason.name === 'AbortError') return
    void reportClientError({
      message: reason instanceof Error ? reason.message : String(reason ?? 'Unhandled rejection'),
      stack: reason instanceof Error ? reason.stack : undefined,
      level: 'error',
    })
  })
}
