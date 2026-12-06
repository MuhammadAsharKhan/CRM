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
