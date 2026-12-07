/**
 * Request schemas shared by the Worker and the app.
 *
 * Each parser reads only whitelisted keys, so protected columns (owner, ids,
 * timestamps, version) can never be mass-assigned: they are simply not read.
 * Parsers return either normalized values or per-field messages.
 */
import type { FieldErrors } from './errors'
import { CUSTOM_FIELD_ENTITIES, CUSTOM_FIELD_TYPES, customKeyFor, type CustomFieldEntity, type CustomFieldType } from './custom'
import { WEBHOOK_EVENTS } from './types'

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
  customData?: Record<string, unknown>
}

/**
 * `customData` is shape-checked here (an object of scalars) and validated
 * against the workspace's definitions in the route, which can read them.
 */
function parseCustomInput(
  raw: Record<string, unknown>,
  fields: FieldErrors,
  value: { customData?: Record<string, unknown> },
  mode: 'create' | 'update',
) {
  if (raw.customData === undefined) {
    if (mode === 'create') value.customData = {}
    return
  }
  const data = raw.customData
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    fields.customData = 'Must be an object.'
    return
  }
  if (Object.keys(data as object).length > 40) {
    fields.customData = 'At most 40 custom fields per record.'
    return
  }
  value.customData = data as Record<string, unknown>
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
  parseCustomInput(raw, fields, value, mode)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type CompanyPayload = {
  assigneeId?: string | null
  name?: string
  domain?: string | null
  industry?: string | null
  size?: (typeof COMPANY_SIZES)[number]
  location?: string | null
  customData?: Record<string, unknown>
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
  parseCustomInput(raw, fields, value, mode)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type DealPayload = {
  assigneeId?: string | null
  title?: string
  companyId?: string | null
  contactId?: string | null
  value?: number
  /** A stage key of the deal's pipeline; the route checks it exists there. */
  stage?: string
  closeDate?: string | null
  nextStep?: string | null
  nextStepAt?: number | null
  pipelineId?: string
  customData?: Record<string, unknown>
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

  if (raw.stage !== undefined && raw.stage !== null && raw.stage !== '') {
    const stage = typeof raw.stage === 'string' ? raw.stage.trim() : ''
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(stage)) fields.stage = 'Must be a stage key.'
    else value.stage = stage
  }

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

  if (raw.nextStep !== undefined) {
    if (raw.nextStep === null || raw.nextStep === '') value.nextStep = null
    else if (typeof raw.nextStep !== 'string' || raw.nextStep.trim().length > 200) fields.nextStep = 'Must be 200 characters or fewer.'
    else value.nextStep = raw.nextStep.trim()
  }

  if (raw.nextStepAt !== undefined) {
    if (raw.nextStepAt === null || raw.nextStepAt === '') value.nextStepAt = null
    else {
      const at = Number(raw.nextStepAt)
      if (!Number.isFinite(at) || at < 0) fields.nextStepAt = 'Must be a timestamp.'
      else value.nextStepAt = Math.round(at)
    }
  }

  if (raw.pipelineId !== undefined && raw.pipelineId !== null && raw.pipelineId !== '') {
    if (typeof raw.pipelineId !== 'string' || raw.pipelineId.length > 64) fields.pipelineId = 'Invalid pipeline.'
    else value.pipelineId = raw.pipelineId
  }

  parseAssignee(raw, fields, value, mode)
  parseCustomInput(raw, fields, value, mode)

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
  /** 'in' = the contact replied; that stops their cadences. */
  direction: 'in' | 'out' | null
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
  if (raw.direction !== undefined && raw.direction !== null && raw.direction !== 'in' && raw.direction !== 'out') {
    fields.direction = 'Must be in or out.'
  }
  if (Object.keys(fields).length) return { ok: false, fields }
  return {
    ok: true,
    value: {
      kind: (raw.kind as ActivityPayload['kind']) ?? 'note',
      body: text as string,
      contactId: (raw.contactId as string) || null,
      dealId: (raw.dealId as string) || null,
      direction: raw.direction === 'in' || raw.direction === 'out' ? raw.direction : null,
    },
  }
}

// Automation ------------------------------------------------------------------

export type EmailTemplatePayload = { name: string; subject: string; body: string }

/** Templates are plain text with `{{merge_tags}}`; the body keeps its newlines. */
export function parseEmailTemplate(body: unknown, mode: 'create' | 'update'): Parsed<Partial<EmailTemplatePayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<EmailTemplatePayload> = {}

  const name = str(raw.name, fields, 'name', { max: 80, required: mode === 'create' })
  if (name) value.name = name
  else if (mode === 'create') fields.name ??= 'Required.'

  const subject = str(raw.subject, fields, 'subject', { max: 200, required: mode === 'create' })
  if (subject) value.subject = subject
  else if (mode === 'create') fields.subject ??= 'Required.'

  if (raw.body !== undefined) {
    if (typeof raw.body !== 'string') fields.body = 'Must be text.'
    else if (raw.body.trim().length > 8000) fields.body = 'Must be 8000 characters or fewer.'
    else if (mode === 'create' && !raw.body.trim()) fields.body = 'Required.'
    else value.body = raw.body
  } else if (mode === 'create') {
    fields.body = 'Required.'
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type SequenceStepPayload = { delayDays: number; templateId: string | null; createTask: boolean }
export type SequencePayload = { name: string; active: boolean; steps: SequenceStepPayload[] }

export const MAX_SEQUENCE_STEPS = 10

/** A cadence: a name and 1–10 ordered steps, each a delay plus a template or task. */
export function parseSequence(body: unknown, mode: 'create' | 'update'): Parsed<Partial<SequencePayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<SequencePayload> = {}

  const name = str(raw.name, fields, 'name', { max: 80, required: mode === 'create' })
  if (name) value.name = name
  else if (mode === 'create') fields.name ??= 'Required.'

  if (raw.active !== undefined) {
    if (typeof raw.active !== 'boolean') fields.active = 'Must be true or false.'
    else value.active = raw.active
  } else if (mode === 'create') value.active = true

  if (raw.steps !== undefined) {
    if (!Array.isArray(raw.steps) || raw.steps.length === 0) fields.steps = 'Add at least one step.'
    else if (raw.steps.length > MAX_SEQUENCE_STEPS) fields.steps = `At most ${MAX_SEQUENCE_STEPS} steps.`
    else {
      const steps: SequenceStepPayload[] = []
      for (const entry of raw.steps) {
        const step = asRecord(entry)
        const delay = Number(step.delayDays ?? 0)
        if (!Number.isInteger(delay) || delay < 0 || delay > 365) {
          fields.steps = 'Each delay must be 0–365 days.'
          break
        }
        if (step.templateId !== undefined && step.templateId !== null && step.templateId !== '' && typeof step.templateId !== 'string') {
          fields.steps = 'Invalid template.'
          break
        }
        const createTask = step.createTask === true
        const templateId = typeof step.templateId === 'string' && step.templateId ? step.templateId : null
        if (!createTask && !templateId) {
          fields.steps = 'Each step needs a template or a task.'
          break
        }
        steps.push({ delayDays: delay, templateId, createTask })
      }
      if (!fields.steps) value.steps = steps
    }
  } else if (mode === 'create') {
    fields.steps = 'Add at least one step.'
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type GoalPayload = { period: 'month' | 'quarter'; metric: 'revenue' | 'deals_won'; target: number; userId: string | null }

/** A forecast goal: a period, one metric, a target and an optional owner. */
export function parseGoal(body: unknown, mode: 'create' | 'update'): Parsed<Partial<GoalPayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<GoalPayload> = {}

  if (raw.period !== undefined || mode === 'create') {
    if (raw.period === 'month' || raw.period === 'quarter') value.period = raw.period
    else fields.period = 'Choose a month or a quarter.'
  }

  if (raw.metric !== undefined || mode === 'create') {
    if (raw.metric === 'revenue' || raw.metric === 'deals_won') value.metric = raw.metric
    else fields.metric = 'Choose revenue or deals won.'
  }

  if (raw.target !== undefined) {
    const target = Number(raw.target)
    if (!Number.isFinite(target) || target < 0 || target > 1_000_000_000_000) fields.target = 'Enter a target between 0 and 1 trillion.'
    else value.target = Math.round(target)
  } else if (mode === 'create') {
    fields.target = 'Required.'
  }

  if (raw.userId !== undefined) {
    if (raw.userId === null || raw.userId === '') value.userId = null
    else if (typeof raw.userId !== 'string' || raw.userId.length > 64) fields.userId = 'Invalid teammate.'
    else value.userId = raw.userId
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type ShareLinkPayload = { entityType: 'deal' | 'company'; entityId: string; ttlDays: number }

/** Creating a share link takes the record and how long the URL stays valid. */
export function parseShareLink(body: unknown): Parsed<ShareLinkPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}

  const entityType = raw.entityType
  if (entityType !== 'deal' && entityType !== 'company') fields.entityType = 'Choose a deal or a company.'

  const entityId = typeof raw.entityId === 'string' ? raw.entityId.trim() : ''
  if (!entityId || entityId.length > 64) fields.entityId = 'Choose a record.'

  const ttlDays = raw.ttlDays === undefined ? 30 : Number(raw.ttlDays)
  if (!Number.isInteger(ttlDays) || ttlDays < 1 || ttlDays > 365) fields.ttlDays = 'Choose 1 to 365 days.'

  if (Object.keys(fields).length) return { ok: false, fields }
  return { ok: true, value: { entityType: entityType as 'deal' | 'company', entityId, ttlDays } }
}

export type WebhookPayload = { url: string; events: (typeof WEBHOOK_EVENTS)[number][]; active: boolean }

/** A webhook: an https URL, one or more known events, and an on/off switch. */
export function parseWebhook(body: unknown, mode: 'create' | 'update'): Parsed<Partial<WebhookPayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<WebhookPayload> = {}

  if (raw.url !== undefined || mode === 'create') {
    const url = typeof raw.url === 'string' ? raw.url.trim() : ''
    if (!url) fields.url = 'Required.'
    else if (url.length > 2000) fields.url = 'That URL is too long.'
    else value.url = url
  }

  if (raw.events !== undefined || mode === 'create') {
    if (!Array.isArray(raw.events) || raw.events.length === 0) {
      fields.events = 'Pick at least one event.'
    } else {
      const events = [...new Set(raw.events)]
      const unknown = events.filter((event) => !(WEBHOOK_EVENTS as readonly unknown[]).includes(event))
      if (unknown.length) fields.events = 'That is not an event this CRM sends.'
      else value.events = events as WebhookPayload['events']
    }
  }

  if (raw.active !== undefined) {
    if (typeof raw.active !== 'boolean') fields.active = 'Must be true or false.'
    else value.active = raw.active
  } else if (mode === 'create') {
    value.active = true
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type EnrollPayload = { contactIds: string[]; dealId: string | null }

/** Enrolling takes 1–200 contacts and an optional deal to attach to each one. */
export function parseEnroll(body: unknown): Parsed<EnrollPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const contactIds: string[] = []
  if (!Array.isArray(raw.contactIds) || raw.contactIds.length === 0) fields.contactIds = 'Choose at least one contact.'
  else if (raw.contactIds.length > 200) fields.contactIds = 'Enroll at most 200 contacts at once.'
  else {
    for (const entry of raw.contactIds) {
      if (typeof entry !== 'string' || !entry || entry.length > 64) {
        fields.contactIds = 'Invalid contact.'
        break
      }
      if (!contactIds.includes(entry)) contactIds.push(entry)
    }
  }
  let dealId: string | null = null
  if (raw.dealId !== undefined && raw.dealId !== null && raw.dealId !== '') {
    if (typeof raw.dealId !== 'string' || raw.dealId.length > 64) fields.dealId = 'Invalid deal.'
    else dealId = raw.dealId
  }
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value: { contactIds, dealId } }
}

/** The workspace's rotting threshold, in days. */
export function parseAutomationSettings(body: unknown): Parsed<{ rotDays: number }> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const rotDays = Number(raw.rotDays)
  if (!Number.isInteger(rotDays) || rotDays < 1 || rotDays > 365) fields.rotDays = 'Must be 1–365 days.'
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value: { rotDays } }
}

export function parseWorkspaceName(body: unknown): Parsed<{ name: string; timezone?: string }> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const name = str(raw.name, fields, 'name', { max: 60, required: true })
  if (!name) fields.name ??= 'Required.'
  // Shape only; the route checks that the zone exists (Intl is not readable here).
  let timezone: string | undefined
  if (raw.timezone !== undefined) {
    if (typeof raw.timezone !== 'string' || raw.timezone.length > 64) fields.timezone = 'Invalid timezone.'
    else timezone = raw.timezone
  }
  return Object.keys(fields).length
    ? { ok: false, fields }
    : { ok: true, value: timezone ? { name: name ?? '', timezone } : { name: name ?? '' } }
}

// Custom fields ---------------------------------------------------------------

export type CustomFieldPayload = {
  entityType: CustomFieldEntity
  key: string
  label: string
  type: CustomFieldType
  options: string[]
  required: boolean
  position: number
}

export function parseCustomField(body: unknown, mode: 'create' | 'update'): Parsed<Partial<CustomFieldPayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<CustomFieldPayload> = {}

  const label = str(raw.label, fields, 'label', { max: 60, required: mode === 'create' })
  if (label) value.label = label
  else if (mode === 'create') fields.label ??= 'Required.'

  if (raw.entityType !== undefined) {
    if (!CUSTOM_FIELD_ENTITIES.includes(raw.entityType as never)) fields.entityType = 'Must be contact, company or deal.'
    else value.entityType = raw.entityType as CustomFieldEntity
  } else if (mode === 'create') fields.entityType = 'Choose contact, company or deal.'

  if (raw.type !== undefined) {
    if (!CUSTOM_FIELD_TYPES.includes(raw.type as never)) fields.type = `Must be one of ${CUSTOM_FIELD_TYPES.join(', ')}.`
    else value.type = raw.type as CustomFieldType
  } else if (mode === 'create') fields.type = 'Choose a field type.'

  const type = value.type
  if (raw.options !== undefined) {
    if (!Array.isArray(raw.options)) fields.options = 'Send the options as a list.'
    else {
      const options = [...new Set(raw.options.filter((o): o is string => typeof o === 'string').map((o) => o.trim()).filter(Boolean))]
      if (options.some((o) => o.length > 60)) fields.options = 'Each option must be 60 characters or fewer.'
      else if (options.length > 50) fields.options = 'At most 50 options.'
      else value.options = options
    }
  }
  const resolvedType = type ?? 'text'
  if ((resolvedType === 'select' || resolvedType === 'multiselect') && !(value.options?.length) && !fields.options) {
    fields.options = 'Select fields need at least one option.'
  }
  if (resolvedType !== 'select' && resolvedType !== 'multiselect' && value.options?.length) value.options = []

  if (raw.required !== undefined) {
    if (typeof raw.required !== 'boolean') fields.required = 'Must be true or false.'
    else value.required = raw.required
  } else if (mode === 'create') value.required = false

  if (raw.position !== undefined) {
    const position = Number(raw.position)
    if (!Number.isInteger(position) || position < 0 || position > 999) fields.position = 'Must be 0–999.'
    else value.position = position
  } else if (mode === 'create') value.position = 0

  // The key is stable and derived from the label: a client cannot choose one that
  // collides with a reserved column or changes after records were written.
  if (raw.key !== undefined) {
    if (typeof raw.key !== 'string' || !/^[a-z][a-z0-9_]{0,39}$/.test(raw.key)) fields.key = 'Use lowercase letters, digits and underscores.'
    else value.key = raw.key
  } else if (label) value.key = customKeyFor(label)

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

// Pipelines -------------------------------------------------------------------

export type PipelinePayload = { name: string; isDefault: boolean }

export function parsePipeline(body: unknown, mode: 'create' | 'update'): Parsed<Partial<PipelinePayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<PipelinePayload> = {}

  const name = str(raw.name, fields, 'name', { max: 60, required: mode === 'create' })
  if (name) value.name = name
  else if (mode === 'create') fields.name ??= 'Required.'

  if (raw.isDefault !== undefined) {
    if (typeof raw.isDefault !== 'boolean') fields.isDefault = 'Must be true or false.'
    else value.isDefault = raw.isDefault
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export type PipelineStagePayload = { key: string; label: string; probability: number; position: number; color: string | null }

/** Stages arrive as a whole list: the pipeline's board is replaced in one write. */
export function parsePipelineStages(body: unknown): Parsed<PipelineStagePayload[]> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  if (!Array.isArray(raw.stages)) return { ok: false, fields: { stages: 'Send the stages as a list.' } }
  if (raw.stages.length < 2) return { ok: false, fields: { stages: 'A pipeline needs at least two stages.' } }
  if (raw.stages.length > 12) return { ok: false, fields: { stages: 'At most 12 stages.' } }

  const seen = new Set<string>()
  const stages: PipelineStagePayload[] = []
  const entries = raw.stages as unknown[]
  entries.forEach((entry, index) => {
    const item = asRecord(entry)
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    if (!label || label.length > 40) {
      fields[`stages.${index}.label`] = 'Enter a stage name (40 characters or fewer).'
      return
    }
    const key = typeof item.key === 'string' && item.key.trim() ? customKeyFor(item.key) : customKeyFor(label)
    if (seen.has(key)) {
      fields[`stages.${index}.label`] = 'Two stages cannot have the same name.'
      return
    }
    seen.add(key)
    const probability = item.probability === undefined ? Math.round((index / Math.max(1, entries.length - 1)) * 100) : Number(item.probability)
    if (!Number.isFinite(probability) || probability < 0 || probability > 100) {
      fields[`stages.${index}.probability`] = 'Probability must be 0–100.'
      return
    }
    const color = typeof item.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(item.color) ? item.color : null
    stages.push({ key, label, probability: Math.round(probability), position: index, color })
  })

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value: stages }
}

// Web-to-lead forms -----------------------------------------------------------

export const LEAD_FORM_FIELD_TYPES = ['text', 'email', 'tel', 'textarea', 'select'] as const

export type LeadFormPayload = {
  name: string
  slug: string
  fields: { key: string; label: string; type: (typeof LEAD_FORM_FIELD_TYPES)[number]; required: boolean; options?: string[] }[]
  redirectUrl: string | null
  honeypot: string
  active: boolean
}

export const slugFor = (value: string) =>
  value
    .toLowerCase()
    .normalize('NFD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)

export function parseLeadForm(body: unknown, mode: 'create' | 'update'): Parsed<Partial<LeadFormPayload>> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<LeadFormPayload> = {}

  const name = str(raw.name, fields, 'name', { max: 80, required: mode === 'create' })
  if (name) {
    value.name = name
    value.slug = slugFor(name)
  } else if (mode === 'create') fields.name ??= 'Required.'

  if (raw.slug !== undefined && raw.slug !== '') {
    const slug = typeof raw.slug === 'string' ? slugFor(raw.slug) : ''
    if (slug.length < 2) fields.slug = 'Use at least two characters.'
    else value.slug = slug
  }
  if (mode === 'create' && !value.slug && !fields.slug) fields.slug = 'Enter a form address.'

  if (raw.fields !== undefined) {
    if (!Array.isArray(raw.fields) || raw.fields.length === 0) fields.fields = 'Add at least one field.'
    else if (raw.fields.length > 12) fields.fields = 'At most 12 fields.'
    else {
      const seen = new Set<string>()
      const list: LeadFormPayload['fields'] = []
      raw.fields.forEach((entry, index) => {
        const item = asRecord(entry)
        const label = typeof item.label === 'string' ? item.label.trim() : ''
        if (!label || label.length > 60) {
          fields.fields = 'Every field needs a label (60 characters or fewer).'
          return
        }
        const type = (typeof item.type === 'string' && LEAD_FORM_FIELD_TYPES.includes(item.type as never) ? item.type : 'text') as LeadFormPayload['fields'][number]['type']
        const key = typeof item.key === 'string' && item.key ? customKeyFor(item.key) : customKeyFor(label)
        if (seen.has(key)) {
          fields.fields = 'Two fields cannot have the same name.'
          return
        }
        seen.add(key)
        const required = item.required === undefined ? key === 'email' : Boolean(item.required)
        const options = Array.isArray(item.options)
          ? [...new Set(item.options.filter((o): o is string => typeof o === 'string').map((o) => o.trim()).filter(Boolean))].slice(0, 50)
          : undefined
        if (type === 'select' && !options?.length) {
          fields.fields = `“${label}” needs at least one option.`
          return
        }
        list.push({ key, label, type, required, ...(type === 'select' ? { options } : {}) })
        void index
      })
      if (!fields.fields) value.fields = list
    }
  } else if (mode === 'create') {
    value.fields = [
      { key: 'name', label: 'Name', type: 'text', required: true },
      { key: 'email', label: 'Email', type: 'email', required: true },
      { key: 'message', label: 'Message', type: 'textarea', required: false },
    ]
  }

  if (raw.redirectUrl !== undefined) {
    if (raw.redirectUrl === null || raw.redirectUrl === '') value.redirectUrl = null
    else {
      const url = typeof raw.redirectUrl === 'string' ? raw.redirectUrl.trim() : ''
      if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 500) fields.redirectUrl = 'Use a full http or https URL.'
      else value.redirectUrl = url
    }
  } else if (mode === 'create') value.redirectUrl = null

  if (raw.honeypot !== undefined) {
    const honeypot = typeof raw.honeypot === 'string' ? raw.honeypot.trim() : ''
    if (!/^[a-zA-Z][a-zA-Z0-9_]{1,30}$/.test(honeypot)) fields.honeypot = 'Use letters, digits and underscores.'
    else value.honeypot = honeypot
  } else if (mode === 'create') value.honeypot = 'company_website'

  if (raw.active !== undefined) {
    if (typeof raw.active !== 'boolean') fields.active = 'Must be true or false.'
    else value.active = raw.active
  } else if (mode === 'create') value.active = true

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

/** Client-side convenience: the first message for a toast. */
export function firstError(fields: FieldErrors): string | null {
  const key = Object.keys(fields)[0]
  if (!key) return null
  return `${key.charAt(0).toUpperCase()}${key.slice(1)}: ${fields[key]}`
}

// Platform control plane -------------------------------------------------------
//
// These parsers cover the three mutations an operator can make. They are hand
// written like the rest of this file: the project does not ship Zod, and adding
// a dependency for three bodies would be a second validation style to maintain.

export type PlatformReason = { reason: string }
export type KillSwitchPayload = { enabled: boolean; reason: string }

/** A non-empty operator reason, kept short enough to read in the audit log. */
export function parsePlatformReason(body: unknown): Parsed<PlatformReason> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: PlatformReason = { reason: '' }
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : ''
  if (reason.length < 3) fields.reason = 'Give a reason of at least 3 characters.'
  else if (reason.length > 300) fields.reason = 'Must be 300 characters or fewer.'
  else value.reason = reason
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

export function parseKillSwitch(body: unknown): Parsed<KillSwitchPayload> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: KillSwitchPayload = { enabled: false, reason: '' }
  if (typeof raw.enabled !== 'boolean') fields.enabled = 'Must be true or false.'
  else value.enabled = raw.enabled
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : ''
  if (reason.length < 3) fields.reason = 'Give a reason of at least 3 characters.'
  else if (reason.length > 300) fields.reason = 'Must be 300 characters or fewer.'
  else value.reason = reason
  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}

// Saved segments ---------------------------------------------------------------

export const SEGMENT_ENTITIES = ['contacts', 'companies', 'deals', 'tasks'] as const
export type SegmentEntity = (typeof SEGMENT_ENTITIES)[number]

/**
 * The filter keys a segment may carry. This list is the whole injection defence:
 * the server reads only these keys and only as strings, then feeds them to the
 * same query builder the list endpoint uses. An unknown key is dropped, never
 * concatenated into SQL.
 */
export const SEGMENT_FILTER_KEYS: Record<SegmentEntity, readonly string[]> = {
  contacts: ['q', 'status', 'companyId', 'sort', 'assignee'],
  companies: ['q', 'sort', 'assignee'],
  deals: ['q', 'stage', 'pipelineId', 'rotting', 'assignee'],
  tasks: ['q', 'status', 'contactId', 'dealId', 'assignee'],
}

export interface SegmentPayload {
  name: string
  entity: SegmentEntity
  filters: Record<string, string>
  isShared: boolean
}

/** A filter value: short, single-line, never SQL. */
function filterValue(raw: unknown): string | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value || value.length > 120 || /[\u0000-\u001f]/.test(value)) return null
  return value
}

export function parseSegment(body: unknown, mode: 'create' | 'update'): Parsed<Partial<SegmentPayload> & { entity?: SegmentEntity }> {
  const raw = asRecord(body)
  const fields: FieldErrors = {}
  const value: Partial<SegmentPayload> & { entity?: SegmentEntity } = {}

  if (raw.name !== undefined || mode === 'create') {
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    if (!name) fields.name = 'Required.'
    else if (name.length > 80) fields.name = 'Must be 80 characters or fewer.'
    else value.name = name
  }

  if (raw.entity !== undefined || mode === 'create') {
    if (!SEGMENT_ENTITIES.includes(raw.entity as SegmentEntity)) fields.entity = 'Choose contacts, companies, deals or tasks.'
    else value.entity = raw.entity as SegmentEntity
  }

  if (raw.filters !== undefined || mode === 'create') {
    const entity = value.entity ?? (raw.entity as SegmentEntity)
    const allowed = SEGMENT_FILTER_KEYS[entity] ?? []
    const source = asRecord(raw.filters)
    const filters: Record<string, string> = {}
    let rejected = false
    for (const [key, rawValue] of Object.entries(source)) {
      if (!allowed.includes(key)) {
        rejected = true
        continue
      }
      const parsed = filterValue(rawValue)
      if (parsed !== null) filters[key] = parsed
    }
    if (rejected) fields.filters = `Only these filters can be saved: ${allowed.join(', ')}.`
    else value.filters = filters
  }

  if (raw.isShared !== undefined) {
    if (typeof raw.isShared !== 'boolean') fields.isShared = 'Must be true or false.'
    else value.isShared = raw.isShared
  } else if (mode === 'create') {
    value.isShared = false
  }

  return Object.keys(fields).length ? { ok: false, fields } : { ok: true, value }
}
