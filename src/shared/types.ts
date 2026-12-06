// Types shared by the Worker (src/worker) and the app (src/app).

export type ContactStatus = 'lead' | 'active' | 'customer' | 'churned'
export const CONTACT_STATUSES: ContactStatus[] = ['lead', 'active', 'customer', 'churned']

export type DealStage = 'lead' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost'
export const DEAL_STAGES: { key: DealStage; label: string }[] = [
  { key: 'lead', label: 'Lead' },
  { key: 'qualified', label: 'Qualified' },
  { key: 'proposal', label: 'Proposal' },
  { key: 'negotiation', label: 'Negotiation' },
  { key: 'won', label: 'Won' },
  { key: 'lost', label: 'Lost' },
]

export type ActivityKind = 'note' | 'call' | 'email' | 'meeting' | 'stage' | 'file' | 'created'

/** A workspace-defined field on top of the built-in record columns. */
export type CustomFieldType = 'text' | 'number' | 'date' | 'select' | 'multiselect' | 'boolean'
export type CustomFieldEntity = 'contact' | 'company' | 'deal'
export type CustomValue = string | number | boolean | string[] | null
export type CustomData = Record<string, CustomValue>

export interface CustomField {
  id: string
  entityType: CustomFieldEntity
  key: string
  label: string
  type: CustomFieldType
  options: string[]
  required: boolean
  position: number
}

/** One stage of one pipeline. Deals store `stage` = this key. */
export interface PipelineStage {
  id: string
  key: string
  label: string
  probability: number
  position: number
  color: string | null
}

export interface Pipeline {
  id: string
  name: string
  isDefault: boolean
  position: number
  stages: PipelineStage[]
}

/** A web-to-lead form: the public URL is `/f/<slug>`. */
export interface LeadFormField {
  key: string
  label: string
  type: 'text' | 'email' | 'tel' | 'textarea' | 'select'
  required: boolean
  options?: string[]
}

export interface LeadForm {
  id: string
  name: string
  slug: string
  fields: LeadFormField[]
  redirectUrl: string | null
  honeypot: string
  active: boolean
  /** Open a deal in the default pipeline for each submission. */
  createDeal: boolean
  submissions?: number
  createdAt: number
}

export interface EmailTemplate {
  id: string
  name: string
  subject: string
  body: string
  createdBy: string | null
  createdAt: number
  updatedAt: number
}

/** One step of a cadence. `createTask` makes a task instead of sending email. */
export interface SequenceStep {
  id: string
  position: number
  delayDays: number
  templateId: string | null
  templateName?: string | null
  createTask: boolean
}

export interface Sequence {
  id: string
  name: string
  active: boolean
  steps: SequenceStep[]
  activeCount?: number
  createdAt: number
  updatedAt: number
}

export type EnrollmentStatus = 'active' | 'paused' | 'completed' | 'stopped'

export interface SequenceEnrollment {
  id: string
  sequenceId: string
  sequenceName?: string
  contactId: string
  contactName?: string | null
  dealId: string | null
  dealTitle?: string | null
  currentStep: number
  nextRunAt: number | null
  status: EnrollmentStatus
  stoppedReason: string | null
  createdAt: number
  updatedAt: number
}

export type NotificationType = 'mention' | 'rotting' | 'sequence'

export interface Notification {
  id: string
  type: NotificationType
  title: string
  body: string | null
  link: string | null
  readAt: number | null
  createdAt: number
}

export interface LeadFormSubmission {
  id: string
  formId: string
  contactId: string | null
  contactName: string | null
  dealId: string | null
  payload: Record<string, string>
  createdAt: number
}

export interface Company {
  id: string
  name: string
  domain: string | null
  industry: string | null
  size: string | null
  location: string | null
  hue: number
  assigneeId: string | null
  assigneeName?: string | null
  createdBy: string | null
  updatedBy: string | null
  createdAt: number
  updatedAt: number
  customData?: CustomData
  contactCount?: number
  dealCount?: number
  openValue?: number
}

export interface Contact {
  id: string
  companyId: string | null
  companyName?: string | null
  firstName: string
  lastName: string
  email: string | null
  phone: string | null
  title: string | null
  status: ContactStatus
  avatarKey: string | null
  hue: number
  lastActivityAt: number
  assigneeId: string | null
  assigneeName?: string | null
  customData?: CustomData
  createdBy: string | null
  updatedBy: string | null
  createdAt: number
  updatedAt: number
}

export interface Deal {
  id: string
  title: string
  companyId: string | null
  companyName?: string | null
  contactId: string | null
  contactName?: string | null
  contactHue?: number | null
  value: number
  /** The stage key inside `pipelineId`; pipelines define what keys exist. */
  stage: string
  /** Optimistic-concurrency token: sent back on move so stale writes can be rejected. */
  version: number
  position: number
  pipelineId: string
  customData?: CustomData
  closeDate: string | null
  nextStep: string | null
  nextStepAt: number | null
  /** True once the daily job flagged the deal as going cold. */
  rotting?: boolean
  assigneeId: string | null
  assigneeName?: string | null
  createdBy: string | null
  updatedBy: string | null
  createdAt: number
  updatedAt: number
}

export interface Activity {
  id: string
  kind: ActivityKind
  body: string
  contactId: string | null
  dealId: string | null
  companyId: string | null
  contactName?: string | null
  dealTitle?: string | null
  actorId: string | null
  /** 'in' marks a reply from the contact, which stops that contact's cadences. */
  direction: 'in' | 'out' | null
  createdAt: number
}

export interface Task {
  id: string
  title: string
  dueAt: number | null
  doneAt: number | null
  contactId: string | null
  dealId: string | null
  contactName?: string | null
  dealTitle?: string | null
  assigneeId: string | null
  assigneeName?: string | null
  createdBy: string | null
  updatedBy: string | null
  createdAt: number
}

export interface StoredFile {
  id: string
  name: string
  size: number
  mime: string
  contactId: string | null
  dealId: string | null
  companyId: string | null
  uploadedBy: string | null
  createdAt: number
}

export interface WorkspaceUser {
  sub: string
  name: string
  email: string
  picture?: string
}

/** Workspace role, resolved server-side from the membership table. */
export type Role = 'owner' | 'admin' | 'member' | 'viewer'

export type ForecastPeriod = 'month' | 'quarter'

/** One row of the forecast: a pipeline or an owner. */
export interface ForecastBucket {
  id: string
  name: string
  weighted: number
  bestCase: number
  committed: number
  openCount: number
  wonCount: number
}

/**
 * Weighted = value × stage probability for open deals expected in the period.
 * Best case is those deals at full value; committed is what was already won.
 */
export interface Forecast {
  period: ForecastPeriod
  /** Inclusive date-only start, e.g. 2026-12-01. */
  start: string
  /** Exclusive date-only end. */
  end: string
  weighted: number
  bestCase: number
  committed: number
  openCount: number
  wonCount: number
  byPipeline: ForecastBucket[]
  byOwner: ForecastBucket[]
}

export type GoalMetric = 'revenue' | 'deals_won'

export interface Goal {
  id: string
  period: ForecastPeriod
  metric: GoalMetric
  target: number
  userId: string | null
  userName: string | null
  /** Computed from won deals in the period, workspace-wide or for that owner. */
  actual: number
  createdAt: number
  updatedAt: number
}

export interface AuditEvent {
  id: string
  actorId: string | null
  actorName: string | null
  action: string
  targetType: string | null
  targetId: string | null
  metadata: Record<string, unknown>
  createdAt: number
}

export type ShareEntityType = 'deal' | 'company'

export interface ShareLink {
  id: string
  entityType: ShareEntityType
  entityId: string
  entityLabel: string | null
  expiresAt: number
  revokedAt: number | null
  createdAt: number
  createdBy: string | null
  /** Only on the create response: the database keeps just the hash. */
  token?: string
}

export const WEBHOOK_EVENTS = [
  'deal.created',
  'deal.updated',
  'deal.deleted',
  'contact.created',
  'contact.updated',
  'contact.deleted',
  'company.created',
  'company.updated',
  'company.deleted',
] as const

export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number]

export interface Webhook {
  id: string
  url: string
  events: WebhookEvent[]
  active: boolean
  createdAt: number
  /** Returned once, when the webhook is created. */
  secret?: string
}

export type AiDraftType = 'followup' | 'summary' | 'next_step'

export interface AiDraft {
  text: string
  /** Calls left for this workspace today. */
  remaining: number
}

/** One meter on Settings → Usage: what has been used against a free-plan cap. */
/** One row of the Overview getting-started card; `done` is derived from data. */
export interface ChecklistItem {
  key: 'company' | 'contact' | 'deal' | 'teammate' | 'email' | 'form'
  label: string
  href: string
  done: boolean
}

export interface Checklist {
  /** Set once the owner dismissed it; the card never comes back. */
  dismissed: boolean
  completed: boolean
  items: ChecklistItem[]
}

export interface UsageMeter {
  used: number
  limit: number
  /** `bytes` renders as MB/GB; `count` renders as a number. */
  unit: 'count' | 'bytes'
}

/** The whole free-plan picture for one workspace, plus the platform state. */
export interface Usage {
  /** The UTC day the daily meters belong to. */
  day: string
  /** When the daily meters reset, as a timestamp (00:00 UTC tomorrow). */
  resetsAt: number
  /** True when the deployment is near a platform limit and expensive work is paused. */
  degraded: boolean
  records: UsageMeter
  storage: UsageMeter
  members: UsageMeter
  aiCalls: UsageMeter
  emails: UsageMeter
  webhooks: UsageMeter
}

export interface Me {
  user: { sub: string; name?: string; email?: string; picture?: string }
  workspace: {
    id: string
    name: string
    role: Role
    seededAt: number | null
    timezone: string
    /** Days without activity before a deal is flagged as rotting. */
    rotDays: number
    /** False until the person finished /onboarding for this workspace. */
    onboarded: boolean
    /** True for the public, read-only demo workspace. */
    demoMode: boolean
  }
  capabilities: { database: boolean; files: boolean }
  /** Workers AI is optional; the UI hides its buttons when it is missing. */
  ai: { available: boolean }
}

export interface Overview {
  kpis: {
    pipelineValue: number
    wonThisMonth: number
    wonLastMonth: number
    openDeals: number
    newContacts: number
    tasksDue: number
  }
  revenueSeries: { label: string; value: number }[]
  stageTotals: { stage: string; count: number; value: number }[]
  recentActivity: Activity[]
  upcomingTasks: Task[]
}
