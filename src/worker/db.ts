import type { MiddlewareHandler } from 'hono'

import { parseCustomData } from '../shared/custom'
import type { AppContext } from './env'

/**
 * The schema version this build needs. Migrations live in migrations/*.sql and
 * are applied by `npm run migrate`; nothing is created at request time.
 * tests/schema-version.test.mjs asserts this equals the highest migration file.
 */
export const SCHEMA_VERSION = 12

export class MigrationRequiredError extends Error {
  constructor() {
    super('The database schema is out of date.')
    this.name = 'MigrationRequiredError'
  }
}

const ready = new WeakMap<D1Database, Promise<void>>()

/**
 * Confirms the database has been migrated to the version this code needs.
 * Cached per isolate; a failure is not cached so a migration can fix it live.
 */
export function ensureSchemaVersion(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .prepare(`SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations`)
      .first<{ version: number }>()
      .then((row) => {
        if (Number(row?.version ?? 0) < SCHEMA_VERSION) throw new MigrationRequiredError()
      })
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

/** Rejects early with a clear message when the database is missing or stale. */
export const requireDb: MiddlewareHandler<AppContext> = async (c, next) => {
  const db = c.env.DB
  if (!db) {
    return c.json(
      { error: 'database_missing', message: 'No database is attached. Create D1 storage named DB and redeploy.' },
      503,
    )
  }
  try {
    await ensureSchemaVersion(db)
  } catch (error) {
    if (error instanceof MigrationRequiredError) {
      return c.json(
        {
          error: 'migration_required',
          message: `The database schema is out of date (needs version ${SCHEMA_VERSION}). Run \`npm run migrate\` locally or \`npm run migrate:remote\`, then reload.`,
        },
        503,
      )
    }
    console.error(error)
    return c.json(
      { error: 'schema_check_failed', message: 'The database could not be read. Check the DB binding and that migrations have run.' },
      503,
    )
  }
  c.set('db', db)
  await next()
}

export const id = () => crypto.randomUUID()
export const now = () => Date.now()

export function hueFor(text: string): number {
  let h = 0
  for (const ch of text) h = (h * 31 + ch.charCodeAt(0)) % 360
  return h
}

type Row = Record<string, unknown>

export function mapCompany(r: Row) {
  return {
    id: r.id as string,
    name: r.name as string,
    domain: (r.domain as string | null) ?? null,
    industry: (r.industry as string | null) ?? null,
    size: (r.size as string | null) ?? null,
    location: (r.location as string | null) ?? null,
    hue: Number(r.hue ?? 220),
    assigneeId: (r.assignee_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    updatedBy: (r.updated_by as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    customData: parseCustomData(r.custom_data),
    ...(r.contact_count !== undefined ? { contactCount: Number(r.contact_count) } : {}),
    ...(r.deal_count !== undefined ? { dealCount: Number(r.deal_count) } : {}),
    ...(r.open_value !== undefined ? { openValue: Number(r.open_value ?? 0) } : {}),
  }
}

export function mapContact(r: Row) {
  return {
    id: r.id as string,
    companyId: (r.company_id as string | null) ?? null,
    companyName: (r.company_name as string | null) ?? null,
    firstName: r.first_name as string,
    lastName: (r.last_name as string) ?? '',
    email: (r.email as string | null) ?? null,
    phone: (r.phone as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    status: r.status as 'lead' | 'active' | 'customer' | 'churned',
    avatarKey: (r.avatar_key as string | null) ?? null,
    hue: Number(r.hue ?? 220),
    lastActivityAt: Number(r.last_activity_at),
    assigneeId: (r.assignee_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    updatedBy: (r.updated_by as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    customData: parseCustomData(r.custom_data),
  }
}

export function mapDeal(r: Row) {
  return {
    id: r.id as string,
    title: r.title as string,
    companyId: (r.company_id as string | null) ?? null,
    companyName: (r.company_name as string | null) ?? null,
    contactId: (r.contact_id as string | null) ?? null,
    contactName: (r.contact_name as string | null) ?? null,
    contactHue: r.contact_hue === null || r.contact_hue === undefined ? null : Number(r.contact_hue),
    value: Number(r.value ?? 0),
    stage: r.stage as string,
    pipelineId: (r.pipeline_id as string) ?? '',
    position: Number(r.position ?? 0),
    version: Number(r.version ?? 0),
    closeDate: (r.close_date as string | null) ?? null,
    nextStep: (r.next_step as string | null) ?? null,
    nextStepAt: r.next_step_at === null || r.next_step_at === undefined ? null : Number(r.next_step_at),
    rotting: r.rot_flagged_at !== null && r.rot_flagged_at !== undefined,
    assigneeId: (r.assignee_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    updatedBy: (r.updated_by as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    customData: parseCustomData(r.custom_data),
  }
}

export function mapActivity(r: Row) {
  return {
    id: r.id as string,
    kind: r.kind as 'note' | 'call' | 'email' | 'meeting' | 'stage' | 'file' | 'created',
    body: r.body as string,
    contactId: (r.contact_id as string | null) ?? null,
    dealId: (r.deal_id as string | null) ?? null,
    companyId: (r.company_id as string | null) ?? null,
    contactName: (r.contact_name as string | null) ?? null,
    dealTitle: (r.deal_title as string | null) ?? null,
    actorId: (r.actor_id as string | null) ?? null,
    direction: r.direction === 'in' || r.direction === 'out' ? (r.direction as 'in' | 'out') : null,
    createdAt: Number(r.created_at),
  }
}

export function mapTask(r: Row) {
  return {
    id: r.id as string,
    title: r.title as string,
    dueAt: r.due_at === null || r.due_at === undefined ? null : Number(r.due_at),
    doneAt: r.done_at === null || r.done_at === undefined ? null : Number(r.done_at),
    contactId: (r.contact_id as string | null) ?? null,
    dealId: (r.deal_id as string | null) ?? null,
    contactName: (r.contact_name as string | null) ?? null,
    dealTitle: (r.deal_title as string | null) ?? null,
    assigneeId: (r.assignee_id as string | null) ?? null,
    createdBy: (r.created_by as string | null) ?? null,
    updatedBy: (r.updated_by as string | null) ?? null,
    createdAt: Number(r.created_at),
  }
}

export function mapEmailTemplate(r: Row) {
  return {
    id: r.id as string,
    name: r.name as string,
    subject: r.subject as string,
    body: r.body as string,
    createdBy: (r.created_by as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}

export function mapSequenceEnrollment(r: Row) {
  return {
    id: r.id as string,
    sequenceId: r.sequence_id as string,
    sequenceName: (r.sequence_name as string | null) ?? undefined,
    contactId: r.contact_id as string,
    contactName: (r.contact_name as string | null) ?? null,
    dealId: (r.deal_id as string | null) ?? null,
    dealTitle: (r.deal_title as string | null) ?? null,
    currentStep: Number(r.current_step ?? 0),
    nextRunAt: r.next_run_at === null || r.next_run_at === undefined ? null : Number(r.next_run_at),
    status: r.status as 'active' | 'paused' | 'completed' | 'stopped',
    stoppedReason: (r.stopped_reason as string | null) ?? null,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}

export function mapNotification(r: Row) {
  return {
    id: r.id as string,
    type: r.type as 'mention' | 'rotting' | 'sequence',
    title: r.title as string,
    body: (r.body as string | null) ?? null,
    link: (r.link as string | null) ?? null,
    readAt: r.read_at === null || r.read_at === undefined ? null : Number(r.read_at),
    createdAt: Number(r.created_at),
  }
}

export function mapGoal(r: Row) {
  return {
    id: r.id as string,
    period: r.period as 'month' | 'quarter',
    metric: r.metric as 'revenue' | 'deals_won',
    target: Number(r.target ?? 0),
    userId: (r.user_id as string | null) ?? null,
    userName: (r.user_name as string | null) ?? null,
    actual: Number(r.actual ?? 0),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  }
}

export function mapAuditEvent(r: Row) {
  let metadata: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse((r.metadata as string) || '{}')
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) metadata = parsed as Record<string, unknown>
  } catch {
    /* a hand-edited row must not break the log */
  }
  return {
    id: r.id as string,
    actorId: (r.actor_id as string | null) ?? null,
    actorName: (r.actor_name as string | null) ?? null,
    action: r.action as string,
    targetType: (r.target_type as string | null) ?? null,
    targetId: (r.target_id as string | null) ?? null,
    metadata,
    createdAt: Number(r.created_at),
  }
}

export function mapShareLink(r: Row) {
  return {
    id: r.id as string,
    entityType: r.entity_type as 'deal' | 'company',
    entityId: r.entity_id as string,
    entityLabel: (r.entity_label as string | null) ?? null,
    expiresAt: Number(r.expires_at),
    revokedAt: r.revoked_at === null || r.revoked_at === undefined ? null : Number(r.revoked_at),
    createdAt: Number(r.created_at),
    createdBy: (r.created_by as string | null) ?? null,
  }
}

export function mapWebhook(r: Row) {
  let events: string[] = []
  try {
    const parsed: unknown = JSON.parse((r.events as string) || '[]')
    if (Array.isArray(parsed)) events = parsed.filter((event): event is string => typeof event === 'string')
  } catch {
    /* an unreadable list means no events, not a crash */
  }
  return {
    id: r.id as string,
    url: r.url as string,
    events: events as import('../shared/types').WebhookEvent[],
    active: Number(r.active ?? 0) === 1,
    createdAt: Number(r.created_at),
  }
}

export function mapFile(r: Row) {
  return {
    id: r.id as string,
    name: r.name as string,
    size: Number(r.size),
    mime: r.mime as string,
    contactId: (r.contact_id as string | null) ?? null,
    dealId: (r.deal_id as string | null) ?? null,
    companyId: (r.company_id as string | null) ?? null,
    uploadedBy: (r.uploaded_by as string | null) ?? null,
    createdAt: Number(r.created_at),
  }
}

// Every join repeats the workspace predicate: a foreign id can never resolve
// across tenants even if a link column somehow pointed outside the workspace.
export const CONTACT_SELECT = `
  SELECT c.*, co.name AS company_name
  FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.workspace_id = c.workspace_id`

export const DEAL_SELECT = `
  SELECT d.*, co.name AS company_name,
    CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
    ct.hue AS contact_hue
  FROM deals d
  LEFT JOIN companies co ON co.id = d.company_id AND co.workspace_id = d.workspace_id
  LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.workspace_id = d.workspace_id`

export const ACTIVITY_SELECT = `
  SELECT a.*,
    CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
    d.title AS deal_title
  FROM activities a
  LEFT JOIN contacts ct ON ct.id = a.contact_id AND ct.workspace_id = a.workspace_id
  LEFT JOIN deals d ON d.id = a.deal_id AND d.workspace_id = a.workspace_id`

export const TASK_SELECT = `
  SELECT t.*,
    CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name,
    d.title AS deal_title
  FROM tasks t
  LEFT JOIN contacts ct ON ct.id = t.contact_id AND ct.workspace_id = t.workspace_id
  LEFT JOIN deals d ON d.id = t.deal_id AND d.workspace_id = t.workspace_id`

/** The columns every record table carries for attribution. */
export const ATTRIBUTION = `created_by, updated_by`
