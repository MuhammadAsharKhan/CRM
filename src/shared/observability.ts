/**
 * Log and error-report primitives shared by the Worker and the app.
 *
 * Redaction runs on the way out of the process, not on the way in, so a value
 * can never reach a log sink unredacted even if a caller forgets.
 */

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g
const AUTH_HEADER = /\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const NAMED_SECRET = /\b(api[_-]?key|token|secret|password|authorization|idempotency-key)\b\s*[:=]\s*"?[^\s",}]{4,}"?/gi
const OPAQUE_BLOB = /\b[A-Za-z0-9+/=_-]{64,}\b/g
const MAX_TEXT = 500

/** Removes emails, credentials and long opaque blobs, then caps the length. */
export function redact(value: string, maxLength = MAX_TEXT): string {
  return value
    .replace(AUTH_HEADER, '$1 [redacted]')
    .replace(NAMED_SECRET, (_match, key: string) => `${key}=[redacted]`)
    .replace(EMAIL, '[email]')
    .replace(OPAQUE_BLOB, '[blob]')
    .slice(0, maxLength)
}

export type LogValue = string | number | boolean | null | undefined

/** A key whose value is a credential, whatever it looks like. */
const SECRET_KEY = /(pass(word|phrase)?|secret|token|api[_-]?key|authorization|cookie|idempotency)/i

/** Redacts string fields of a structured log object; leaves numbers/booleans alone. */
export function redactFields(fields: Record<string, LogValue>): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {}
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue
    if (typeof value !== 'string') {
      out[key] = value
      continue
    }
    // A field *named* like a credential is redacted even when the value has no
    // recognisable shape: a short token is still a token.
    out[key] = SECRET_KEY.test(key) && value.length > 0 ? '[redacted]' : redact(value, 1000)
  }
  return out
}

export interface ErrorReport {
  /** Where the error happened. */
  source: 'client' | 'worker'
  message: string
  stack?: string
  /** Route or screen the error came from. */
  route?: string
  /** Correlates a client report with the request that produced it. */
  requestId?: string
  level?: 'error' | 'warn'
  extra?: Record<string, string | number | boolean>
}

/**
 * The seam every reporting backend implements. Swap in Sentry, Honeycomb, an
 * HTTP webhook or the default console adapter without touching call sites.
 */
export interface ErrorReportingAdapter {
  name: string
  capture(report: ErrorReport): void | Promise<void>
}

/** Builds a reporter that fans one report out to every adapter, never throwing. */
export function createErrorReporter(adapters: ErrorReportingAdapter[]): (report: ErrorReport) => Promise<void> {
  return async (report) => {
    for (const adapter of adapters) {
      try {
        await adapter.capture(report)
      } catch {
        // A failed reporter must never turn into the next error.
      }
    }
  }
}
