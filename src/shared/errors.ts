/** Stable API error codes. Clients may branch on these; messages are for humans. */
export type ErrorCode =
  | 'unauthenticated'
  | 'auth_not_configured'
  | 'access_revoked'
  | 'workspace_suspended'
  | 'read_only_demo'
  | 'invitation_expired'
  | 'invitation_used'
  | 'already_member'
  | 'last_owner'
  | 'invalid_assignee'
  | 'cross_workspace_link'
  | 'validation_error'
  | 'invalid_json'
  | 'not_found'
  | 'conflict'
  | 'stale_write'
  | 'pipeline_default'
  | 'pipeline_in_use'
  | 'stage_in_use'
  | 'neighbour_moved'
  | 'invalid_neighbour'
  | 'unauthorized'
  | 'forbidden'
  | 'payload_too_large'
  | 'storage_missing'
  | 'database_missing'
  | 'migration_required'
  | 'idempotency_conflict'
  | 'rate_limited'
  | 'plan_limit'
  | 'service_busy'
  | 'ai_unavailable'
  | 'internal_error'

/** Field name → message, for form-level feedback. */
export type FieldErrors = Record<string, string>

/** The one failure shape every endpoint returns. */
export interface ApiFailure {
  error: ErrorCode
  message: string
  fields?: FieldErrors
}

export function isApiFailure(value: unknown): value is ApiFailure {
  if (!value || typeof value !== 'object') return false
  const body = value as Partial<ApiFailure>
  return typeof body.error === 'string' && typeof body.message === 'string'
}

/** First field error, for a toast when the UI has no inline error slot. */
export function firstFieldError(failure: ApiFailure): string | null {
  const fields = failure.fields
  if (!fields) return null
  const key = Object.keys(fields)[0]
  if (!key) return null
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}: ${fields[key]}`
}
