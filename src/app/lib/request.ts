/**
 * The transport behind `api()`.
 *
 * It has no imports on purpose: the retry rule (a 401 refreshes the token once
 * and retries; a second one ends the session) is the part worth testing, and
 * keeping Firebase and fetch out of it lets a test drive it directly.
 */

export class ApiError extends Error {
  status: number
  code?: string
  fields?: Record<string, string>

  constructor(status: number, message: string, code?: string, fields?: Record<string, string>) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.fields = fields
  }
}

export type RequestInitWithJson = RequestInit & { json?: unknown }

export interface RequestDeps {
  /** One HTTP call with the token to present (or none). */
  send: (path: string, init: RequestInitWithJson | undefined, token: string | null) => Promise<Response>
  /** The current ID token; `forceRefresh` asks the provider for a new one. */
  token: (forceRefresh?: boolean) => Promise<string | null>
  /** Signs out and sends the browser to /auth. */
  endSession: () => Promise<void>
}

/** Turns a response into a value, or into an `ApiError` carrying the server code. */
export async function parseResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    // statusText is empty on HTTP/2 and for some proxies, which would otherwise
    // put a blank error on screen.
    let message = response.statusText || 'Something went wrong. Please try again.'
    let code: string | undefined
    let fields: Record<string, string> | undefined
    try {
      const body = (await response.json()) as { error?: string; message?: string; fields?: Record<string, string> }
      message = body.message ?? body.error ?? message
      code = body.error
      fields = body.fields
    } catch {
      /* no body */
    }
    throw new ApiError(response.status, message, code, fields)
  }
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

/**
 * `fetch` rejects with a bare TypeError ("Failed to fetch" in Chrome,
 * "Load failed" in Safari) when the network is down. Those browser strings are
 * true but useless on screen, so they become one sentence a person can act on.
 */
async function call(
  send: RequestDeps['send'],
  path: string,
  init: RequestInitWithJson | undefined,
  token: string | null,
): Promise<Response> {
  try {
    return await send(path, init, token)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(0, 'Could not reach the server. Check your connection and try again.', 'network_error')
  }
}

/**
 * Sends a request with the current token. A 401 refreshes the token once and
 * retries, because an ID token can expire between requests; a second 401 means
 * the session is really gone, so the session ends instead of looping.
 */
export async function request<T>(
  path: string,
  init: RequestInitWithJson | undefined,
  { send, token, endSession }: RequestDeps,
): Promise<T> {
  const first = await call(send, path, init, await token())
  if (first.status !== 401) return parseResponse<T>(first)

  const refreshed = await token(true)
  if (refreshed) {
    const retry = await call(send, path, init, refreshed)
    if (retry.status !== 401) return parseResponse<T>(retry)
  }

  await endSession()
  throw new ApiError(401, 'Your session expired. Sign in again.', 'unauthenticated')
}
