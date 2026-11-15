/**
 * Request schemas shared by the Worker and the app.
 *
 * Each parser reads only whitelisted keys, so protected columns (owner, ids,
 * timestamps, version) can never be mass-assigned: they are simply not read.
 * Parsers return either normalized values or per-field messages.
 */
import type { FieldErrors } from './errors'

export type Parsed<T> = { ok: true; value: T } | { ok: false; fields: FieldErrors }

export const CONTACT_STATUSES = ['lead', 'active', 'customer', 'churned'] as const
export const COMPANY_SIZES = ['Unknown', '1 to 10', '10 to 50', '50 to 200', '200 to 500', '500 to 1000', '1000+'] as const
export const DEAL_STAGES = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost'] as const
export const ACTIVITY_KINDS = ['note', 'call', 'email', 'meeting'] as const

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

type Record_ = Record<string, unknown>

export function asRecord(value: unknown): Record_ {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record_) : {}
}

function str(
  raw: unknown,
  fields: FieldErrors,
  key: string,
  { max, required = false }: { max: number; required?: boolean },
): string | undefined {
  if (raw === undefined) return undefined
  if (raw === null || raw === '') {
    if (required) fields[key] = 'Required.'
    return required ? undefined : ''
  }
  if (typeof raw !== 'string') {
    fields[key] = 'Must be text.'
    return undefined
  }
  const value = raw.trim()
  if (!value) {
    if (required) fields[key] = 'Required.'
    return required ? undefined : ''
  }
  if (value.length > max) {
    fields[key] = `Must be ${max} characters or fewer.`
    return undefined
  }
  return value
}

function nullable(value: string | undefined): string | null | undefined {
  if (value === undefined) return undefined
  return value === '' ? null : value
}

export type ContactPayload = {
  assigneeId?: string | null
  firstName?: string
  lastName?: string
  email?: string | null
  phone?: string | null
  title?: string | null
  status?: (typeof CONTACT_STATUSES)[number]
  companyId?: string | null
}

/** `assigneeId` is any active member id, or null to leave a record unassigned. */
function parseAssignee(raw: Record<string, unknown>, fields: FieldErrors, value: { assigneeId?: string | null }, mode: 'create' | 'update') {
  if (raw.assigneeId === undefined) {
    if (mode === 'create') value.assigneeId = null
    return
  }
  if (raw.assigneeId === null || raw.assigneeId === '') value.assigneeId = null
  else if (typeof raw.assigneeId !== 'string' || raw.assigneeId.length > 64) fields.assigneeId = 'Invalid assignee.'
  else value.assigneeId = raw.assigneeId
}

export function parseContact(body: unknown, mode: 'create' | 'update'): Parsed<ContactPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: ContactPayload = {}

  const firstName = str(raw.firstName, fields, 'firstName', { max: 80, required: mode === 'create' })
  if (firstName !== undefined) value.firstName = firstName
  else if (mode === 'create') fields.firstName ??= 'Required.'

  const lastName = str(raw.lastName, fields, 'lastName', { max: 80 })
  if (mode === 'create') value.lastName = lastName ?? ''
  else if (lastName !== undefined) value.lastName = lastName

  const email = str(raw.email, fields, 'email', { max: 160 })
  if (email && !EMAIL.test(email)) fields.email = 'Must be an email address.'
  if (mode === 'create') value.email = nullable(email) ?? null
  else if (email !== undefined) value.email = nullable(email)

  const phone = str(raw.phone, fields, 'phone', { max: 40 })
  if (mode === 'create') value.phone = nullable(phone) ?? null
  else if (phone !== undefined) value.phone = nullable(phone)

  const title = str(raw.title, fields, 'title', { max: 80 })
  if (mode === 'create') value.title = nullable(title) ?? null
  else if (title !== undefined) value.title = nullable(title)

  if (raw.status !== undefined) {
    if (!CONTACT_STATUSES.includes(raw.status as never)) fields.status = `Must be one of ${CONTACT_STATUSES.join(', ')}.`
    else value.status = raw.status as ContactPayload['status']
  } else if (mode === 'create') value.status = 'lead'

  if (raw.companyId !== undefined) {
    if (raw.companyId === null || raw.companyId === '') value.companyId = null
    else if (typeof raw.companyId !== 'string' || raw.companyId.length > 64) fields.companyId = 'Invalid company.'
    else value.companyId = raw.companyId
  } else if (mode === 'create') value.companyId = null

  parseAssignee(raw, fields, value, mode)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type CompanyPayload = {
  assigneeId?: string | null
  name?: string
  domain?: string | null
  industry?: string | null
  size?: (typeof COMPANY_SIZES)[number]
  location?: string | null
}

export function parseCompany(body: unknown, mode: 'create' | 'update'): Parsed<CompanyPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: CompanyPayload = {}

  const name = str(raw.name, fields, 'name', { max: 120, required: mode === 'create' })
  if (name !== undefined) value.name = name
  // `str` only sees a missing key as "absent", so create mode has to require it here.
  else if (mode === 'create') fields.name ??= 'Required.'

  for (const [key, max] of [
    ['domain', 120],
    ['industry', 80],
    ['location', 120],
  ] as const) {
    const parsed = str(raw[key], fields, key, { max })
    if (mode === 'create') value[key] = nullable(parsed) ?? null
    else if (parsed !== undefined) value[key] = nullable(parsed)
  }

  if (raw.size !== undefined) {
    if (!COMPANY_SIZES.includes(raw.size as never)) fields.size = `Must be one of ${COMPANY_SIZES.join(', ')}.`
    else value.size = raw.size as CompanyPayload['size']
  } else if (mode === 'create') value.size = 'Unknown'

  parseAssignee(raw, fields, value, mode)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type DealPayload = {
  assigneeId?: string | null
  title?: string
  companyId?: string | null
  contactId?: string | null
  value?: number
  stage?: (typeof DEAL_STAGES)[number]
  closeDate?: string | null
  afterId?: string | null
  beforeId?: string | null
  version?: number
}

export function parseDeal(body: unknown, mode: 'create' | 'update'): Parsed<DealPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: DealPayload = {}

  const title = str(raw.title, fields, 'title', { max: 120, required: mode === 'create' })
  if (title !== undefined) value.title = title
  else if (mode === 'create') fields.title ??= 'Required.'

  if (raw.value !== undefined) {
    const amount = Number(raw.value)
    if (!Number.isFinite(amount) || amount < 0) fields.value = 'Must be zero or more.'
    else if (amount > 1_000_000_000) fields.value = 'Must be at most 1,000,000,000.'
    else value.value = Math.round(amount)
  } else if (mode === 'create') value.value = 0

  if (raw.stage !== undefined) {
    if (!DEAL_STAGES.includes(raw.stage as never)) fields.stage = `Must be one of ${DEAL_STAGES.join(', ')}.`
    else value.stage = raw.stage as DealPayload['stage']
  } else if (mode === 'create') value.stage = 'lead'

  for (const key of ['companyId', 'contactId'] as const) {
    if (raw[key] === undefined) {
      if (mode === 'create') value[key] = null
      continue
    }
    if (raw[key] === null || raw[key] === '') value[key] = null
    else if (typeof raw[key] !== 'string' || (raw[key] as string).length > 64) fields[key] = 'Invalid id.'
    else value[key] = raw[key] as string
  }

  if (raw.closeDate !== undefined) {
    if (raw.closeDate === null || raw.closeDate === '') value.closeDate = null
    else if (typeof raw.closeDate !== 'string' || !ISO_DATE.test(raw.closeDate)) fields.closeDate = 'Must be YYYY-MM-DD.'
    else value.closeDate = raw.closeDate
  } else if (mode === 'create') value.closeDate = null

  parseAssignee(raw, fields, value, mode)

  // Move fields: validated but never mass-assigned elsewhere.
  for (const key of ['afterId', 'beforeId'] as const) {
    if (raw[key] === undefined) continue
    if (raw[key] === null || raw[key] === '') value[key] = null
    else if (typeof raw[key] !== 'string' || (raw[key] as string).length > 64) fields[key] = 'Invalid id.'
    else value[key] = raw[key] as string
  }
  if (raw.version !== undefined) {
    const version = Number(raw.version)
    if (!Number.isInteger(version) || version < 0) fields.version = 'Must be a non-negative integer.'
    else value.version = version
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type TaskPayload = {
  assigneeId?: string | null
  title?: string
  dueAt?: number | null
  done?: boolean
  contactId?: string | null
  dealId?: string | null
}

export function parseTask(body: unknown, mode: 'create' | 'update'): Parsed<TaskPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: TaskPayload = {}

  const title = str(raw.title, fields, 'title', { max: 160, required: mode === 'create' })
  if (title !== undefined) value.title = title
  else if (mode === 'create') fields.title ??= 'Required.'

  if (raw.dueAt !== undefined) {
    if (raw.dueAt === null) value.dueAt = null
    else {
      const dueAt = Number(raw.dueAt)
      if (!Number.isFinite(dueAt) || dueAt < 0) fields.dueAt = 'Must be a timestamp.'
      else value.dueAt = Math.round(dueAt)
    }
  } else if (mode === 'create') value.dueAt = null

  if (raw.done !== undefined) {
    if (typeof raw.done !== 'boolean') fields.done = 'Must be true or false.'
    else value.done = raw.done
  }

  for (const key of ['contactId', 'dealId'] as const) {
    if (raw[key] === undefined) {
      if (mode === 'create') value[key] = null
      continue
    }
    if (raw[key] === null || raw[key] === '') value[key] = null
    else if (typeof raw[key] !== 'string' || (raw[key] as string).length > 64) fields[key] = 'Invalid id.'
    else value[key] = raw[key] as string
  }

  parseAssignee(raw, fields, value, mode)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type ActivityPayload = {
  kind: (typeof ACTIVITY_KINDS)[number]
  body: string
  contactId: string | null
  dealId: string | null
}

export function parseActivity(body: unknown): Parsed<ActivityPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const text = str(raw.body, fields, 'body', { max: 2000, required: true })
  if (text === undefined) fields.body ??= 'Required.'
  if (raw.kind !== undefined && !ACTIVITY_KINDS.includes(raw.kind as never)) {
    fields.kind = `Must be one of ${ACTIVITY_KINDS.join(', ')}.`
  }
  for (const key of ['contactId', 'dealId'] as const) {
    if (raw[key] !== undefined && raw[key] !== null && raw[key] !== '' && typeof raw[key] !== 'string') fields[key] = 'Invalid id.'
  }
  if (Object.keys(fields).length) return { ok: false, fields }
  return {
    ok: true,
    value: {
      kind: (raw.kind as ActivityPayload['kind']) ?? 'note',
      body: text as string,
      contactId: (raw.contactId as string) || null,
      dealId: (raw.dealId as string) || null,
    },
  }
}

export function parseWorkspaceName(body: unknown): Parsed<{ name: string }> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const name = str(raw.name, fields, 'name', { max: 60, required: true })
  if (!name) fields.name ??= 'Required.'
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value: { name: name ?? '' } }
}

/** Client-side convenience: the first message for a toast. */
export function firstError(fields: FieldErrors): string | null {
  const key = Object.keys(fields)[0]
  if (!key) return null
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}: ${fields[key]}`
}
