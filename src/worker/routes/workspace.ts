import { Hono } from 'hono'

import { fail, readJson } from '../http'
import { privateJson } from '../auth'
import { ACTIVITY_SELECT, TASK_SELECT, mapActivity, mapTask, now } from '../db'
import type { AppContext } from '../env'
import { emailProvider } from '../email'
import { clearWorkspace, seedWorkspace } from '../seed'
import { forbidUnless } from '../permissions'
import { defaultPipelineId, stagesFor } from '../pipelines'
import { markOnboarded, renameWorkspace } from '../tenancy'
import { INVITABLE_ROLES, createInvitation, isInviteEmail, normalizeEmail } from './invitations'
import { isValidTimeZone, monthKeyInZone, monthLabel, recentMonthKeys } from '../time'
import type { Checklist, ChecklistItem, Me, Overview, Role } from '../../shared/types'
import { parseAutomationSettings, parseWorkspaceName } from '../../shared/schemas'
import { readPaging } from '../../shared/pagination'

export const workspace = new Hono<AppContext>()

// The workspace is already resolved and provisioned by requireAuth, so `/me`
// only reports it: no request can choose or create a different one.
workspace.get('/me', async (c) => {
  const user = c.get('user')
  const ws = c.get('workspace')
  const body: Me = {
    user: { sub: user.sub, name: user.name, email: user.email, picture: user.picture },
    workspace: {
      id: ws.id,
      name: ws.name,
      role: ws.role,
      seededAt: ws.seededAt,
      timezone: ws.timezone,
      rotDays: ws.rotDays,
      onboarded: ws.onboardedAt !== null,
      demoMode: ws.demoMode,
    },
    capabilities: { database: true, files: Boolean(c.env.FILES) },
    ai: { available: Boolean(c.env.AI) },
  }
  return privateJson(c, body)
})

workspace.patch('/workspace', async (c) => {
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseWorkspaceName(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  if (parsed.value.timezone !== undefined && !isValidTimeZone(parsed.value.timezone)) {
    return fail(c, 'validation_error', 'Check the highlighted fields.', 400, { timezone: 'Use an IANA timezone, e.g. Europe/Berlin.' })
  }
  await renameWorkspace(c.get('db'), c.get('workspace'), parsed.value.name, parsed.value.timezone)
  return privateJson(c, { ok: true })
})

/** The automation settings the daily rotting job reads. */
workspace.patch('/workspace/automation', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const parsed = parseAutomationSettings(json.body)
  if (!parsed.ok) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, parsed.fields)
  await c.get('db').prepare(`UPDATE workspaces SET rot_days = ? WHERE id = ?`).bind(parsed.value.rotDays, c.get('workspace').id).run()
  return privateJson(c, { rotDays: parsed.value.rotDays })
})

/**
 * `POST /api/workspace/provision` — the last step of /onboarding.
 *
 * The workspace already exists (first sign-in provisioned it), so this sets its
 * name and timezone, applies the sample-data choice, marks onboarding done and
 * issues the teammate invitations in one call. Only the resolved workspace is
 * touched, and only by a role that may change settings.
 */
workspace.post('/workspace/provision', async (c) => {
  const denied = forbidUnless(c, 'manage_settings')
  if (denied) return denied
  const json = await readJson(c)
  if (!json.ok) return fail(c, 'invalid_json', 'The request body is not valid JSON.', 400)
  const body = (json.body ?? {}) as Record<string, unknown>

  const fields: Record<string, string> = {}
  const rawName = typeof body.name === 'string' ? body.name.trim() : ''
  if (rawName.length < 1 || rawName.length > 60) fields.name = 'Enter a workspace name (1–60 characters).'

  const rawTimezone = typeof body.timezone === 'string' ? body.timezone.trim() : ''
  if (rawTimezone && !isValidTimeZone(rawTimezone)) {
    fields.timezone = 'Use an IANA timezone, e.g. Europe/Berlin.'
  }

  const sampleData = body.sampleData === undefined ? true : body.sampleData
  if (typeof sampleData !== 'boolean') fields.sampleData = 'Choose whether to start with sample data.'

  const rawInvites = body.invites === undefined ? [] : body.invites
  const invites: { email: string; role: Role }[] = []
  if (!Array.isArray(rawInvites)) {
    fields.invites = 'Send invitations as a list.'
  } else if (rawInvites.length > 10) {
    fields.invites = 'Invite up to 10 teammates at a time.'
  } else {
    for (const entry of rawInvites) {
      const item = (entry ?? {}) as Record<string, unknown>
      const email = typeof item.email === 'string' ? normalizeEmail(item.email) : ''
      const role = (typeof item.role === 'string' ? item.role : 'member') as Role
      if (!isInviteEmail(email)) {
        fields.invites = 'One of those email addresses is not valid.'
        break
      }
      if (!INVITABLE_ROLES.includes(role)) {
        fields.invites = 'Choose admin, member or viewer for each teammate.'
        break
      }
      // The same address twice is one invitation, not an error.
      if (!invites.some((invite) => invite.email === email)) invites.push({ email, role })
    }
  }

  if (Object.keys(fields).length) return fail(c, 'validation_error', 'Check the highlighted fields.', 400, fields)

  const db = c.get('db')
  const ws = c.get('workspace')
  const timezone = rawTimezone || ws.timezone

  await renameWorkspace(db, ws, rawName, timezone)
  // Off means "start empty": whatever the first sign-in seeded is removed.
  if (sampleData === false) await clearWorkspace(db, ws.id)
  else if (ws.seededAt === null) await seedWorkspace(db, c.get('identity').userId, ws.id)

  const onboardedAt = await markOnboarded(db, ws.id)

  const created = []
  for (const invite of invites) {
    created.push(
      await createInvitation(db, {
        workspaceId: ws.id,
        email: invite.email,
        role: invite.role,
        invitedBy: c.get('identity').userId,
      }),
    )
  }

  return privateJson(c, {
    workspace: { id: ws.id, name: rawName, role: ws.role, timezone, onboardedAt },
    invitations: created.map((invite) => ({
      email: invite.email,
      role: invite.role,
      expiresAt: invite.expiresAt,
      // Shown once, so the new owner can copy the links out.
      token: invite.token,
    })),
  })
})

workspace.post('/workspace/reset', async (c) => {
  const denied = forbidUnless(c, 'destructive')
  if (denied) return denied
  const db = c.get('db')
  const ws = c.get('workspace')
  await clearWorkspace(db, ws.id)
  await seedWorkspace(db, c.get('identity').userId, ws.id)
  return privateJson(c, { ok: true })
})

workspace.delete('/workspace/data', async (c) => {
  const denied = forbidUnless(c, 'destructive')
  if (denied) return denied
  await clearWorkspace(c.get('db'), c.get('workspace').id)
  return privateJson(c, { ok: true })
})

/**
 * `DELETE /api/workspace` — the owner deletes the workspace and everything in it.
 *
 * The account and its `users` row stay: the next request provisions a fresh
 * workspace, exactly like a first sign-in. Every tenant table is cleared before
 * the `workspaces` row (some carry a `REFERENCES workspaces(id)` clause), and the
 * R2 objects are removed by the keys the `files` rows still hold, because no
 * cascade can reach storage.
 */
workspace.delete('/workspace', async (c) => {
  const denied = forbidUnless(c, 'destructive')
  if (denied) return denied
  const db = c.get('db')
  const workspaceId = c.get('workspace').id

  const files = await db.prepare(`SELECT key FROM files WHERE workspace_id = ?`).bind(workspaceId).all<{ key: string }>()
  const keys = files.results.map((row) => row.key).filter(Boolean)

  const tables = [
    'activities',
    'tasks',
    'files',
    'deals',
    'contacts',
    'companies',
    'notifications',
    'sequence_enrollments',
    'sequence_steps',
    'sequences',
    'email_templates',
    'share_links',
    'goals',
    'webhooks',
    'webhook_deliveries',
    'ai_usage',
    'custom_fields',
    'pipelines',
    'pipeline_stages',
    'lead_form_submissions',
    'lead_forms',
    'saved_segments',
    'user_tours',
    'rate_limits',
    'idempotency_keys',
    'usage_counters',
    'r2_ops',
    'memberships',
    'invitations',
  ]
  await db.batch(tables.map((table) => db.prepare(`DELETE FROM ${table} WHERE workspace_id = ?`).bind(workspaceId)))
  await db.prepare(`DELETE FROM workspaces WHERE id = ?`).bind(workspaceId).run()

  // Storage last: a failed delete leaves an orphan object (visible in the
  // bucket), never a row pointing at a missing object.
  if (c.env.FILES) {
    for (let offset = 0; offset < keys.length; offset += 100) {
      await c.env.FILES.delete(keys.slice(offset, offset + 100))
    }
  }

  return privateJson(c, { ok: true, deleted: { files: keys.length } })
})

/**
 * Dashboard totals. Month boundaries follow the workspace's timezone, not UTC:
 * `close_date` is a date-only string, so the first day of "this month" is the
 * workspace's calendar date. A UTC server would otherwise report the wrong
 * month for any workspace that is not on UTC around midnight.
 */
/**
 * The getting-started card. Every step is true or false from the workspace's own
 * data, so the card reflects reality however the records were created; only the
 * dismissal is stored. Demo visitors never see it (they cannot act on it).
 */
workspace.get('/checklist', async (c) => {
  const db = c.get('db')
  const ws = c.get('workspace')
  const [counts, dismissed] = await db.batch([
    db.prepare(
      `SELECT (SELECT COUNT(*) FROM companies WHERE workspace_id = ?1 AND deleted_at IS NULL) AS companies,
              (SELECT COUNT(*) FROM contacts WHERE workspace_id = ?1 AND deleted_at IS NULL) AS contacts,
              (SELECT COUNT(*) FROM deals WHERE workspace_id = ?1 AND deleted_at IS NULL) AS deals,
              (SELECT COUNT(*) FROM lead_forms WHERE workspace_id = ?1) AS forms,
              (SELECT COUNT(*) FROM memberships WHERE workspace_id = ?1 AND status = 'active') AS members,
              (SELECT COUNT(*) FROM invitations WHERE workspace_id = ?1 AND status = 'pending') AS invitations`,
    ).bind(ws.id),
    db.prepare(`SELECT checklist_dismissed_at FROM workspaces WHERE id = ?`).bind(ws.id),
  ])
  const row = counts.results[0] as {
    companies: number
    contacts: number
    deals: number
    forms: number
    members: number
    invitations: number
  }
  const items: ChecklistItem[] = [
    { key: 'company', label: 'Add your first company', href: '/companies', done: Number(row.companies) > 0 },
    { key: 'contact', label: 'Add a contact', href: '/contacts', done: Number(row.contacts) > 0 },
    { key: 'deal', label: 'Create a deal', href: '/deals', done: Number(row.deals) > 0 },
    { key: 'teammate', label: 'Invite a teammate', href: '/settings', done: Number(row.members) > 1 || Number(row.invitations) > 0 },
    { key: 'email', label: 'Connect your email provider', href: '/settings', done: emailProvider(c.env) !== null },
    { key: 'form', label: 'Publish a lead form', href: '/settings', done: Number(row.forms) > 0 },
  ]
  const body: Checklist = {
    dismissed: (dismissed.results[0] as { checklist_dismissed_at: number | null } | undefined)?.checklist_dismissed_at != null,
    completed: items.every((item) => item.done),
    items,
  }
  return privateJson(c, body)
})

/** Dismissing is permanent for the workspace, so the card never reappears. */
workspace.post('/checklist/dismiss', async (c) => {
  await c.get('db').prepare(`UPDATE workspaces SET checklist_dismissed_at = ? WHERE id = ?`).bind(now(), c.get('workspace').id).run()
  return privateJson(c, { dismissed: true })
})

workspace.get('/overview', async (c) => {
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const workspaceTimezone = c.get('workspace').timezone
  const t = now()

  const currentMonth = monthKeyInZone(t, workspaceTimezone)
  const monthStart = `${currentMonth}-01`
  const [previousMonth] = recentMonthKeys(currentMonth, 2)
  const previousMonthStart = `${previousMonth}-01`
  const seriesMonths = recentMonthKeys(currentMonth, 6)
  const seriesStart = `${seriesMonths[0]}-01`

  const [pipeline, wonThis, wonLast, openDeals, newContacts, tasksDue, stages, revenue, activity, tasks] = await db.batch([
    db.prepare(`SELECT COALESCE(SUM(value),0) AS v FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND stage NOT IN ('won','lost')`).bind(workspaceId),
    db.prepare(`SELECT COALESCE(SUM(value),0) AS v FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND stage = 'won' AND close_date >= ?`).bind(workspaceId, monthStart),
    db.prepare(`SELECT COALESCE(SUM(value),0) AS v FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND stage = 'won' AND close_date >= ? AND close_date < ?`).bind(workspaceId, previousMonthStart, monthStart),
    db.prepare(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND stage NOT IN ('won','lost')`).bind(workspaceId),
    db.prepare(`SELECT COUNT(*) AS n FROM contacts WHERE workspace_id = ? AND deleted_at IS NULL AND created_at >= ?`).bind(workspaceId, t - 30 * 86_400_000),
    db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE workspace_id = ? AND deleted_at IS NULL AND done_at IS NULL AND due_at IS NOT NULL AND due_at <= ?`).bind(workspaceId, t + 86_400_000),
    db.prepare(`SELECT stage, COUNT(*) AS n, COALESCE(SUM(value),0) AS v FROM deals WHERE workspace_id = ? AND deleted_at IS NULL GROUP BY stage`).bind(workspaceId),
    db
      .prepare(
        `SELECT substr(close_date, 1, 7) AS ym, COALESCE(SUM(value),0) AS v FROM deals
         WHERE workspace_id = ? AND deleted_at IS NULL AND stage = 'won' AND close_date >= ? GROUP BY ym ORDER BY ym`,
      )
      .bind(workspaceId, seriesStart),
    db.prepare(`${ACTIVITY_SELECT} WHERE a.workspace_id = ? AND a.deleted_at IS NULL ORDER BY a.created_at DESC LIMIT 8`).bind(workspaceId),
    db.prepare(`${TASK_SELECT} WHERE t.workspace_id = ? AND t.deleted_at IS NULL AND t.done_at IS NULL ORDER BY t.due_at IS NULL, t.due_at ASC LIMIT 6`).bind(workspaceId),
  ])

  const byMonth = new Map((revenue.results as { ym: string; v: number }[]).map((r) => [r.ym, Number(r.v)]))
  const months = seriesMonths.map((key) => ({ label: monthLabel(key), value: byMonth.get(key) ?? 0 }))

  // The stage bars follow the workspace's own default pipeline, not a fixed list.
  const pipelineId = await defaultPipelineId(db, workspaceId)
  const defaultStages = await stagesFor(db, pipelineId)
  const stageRows = stages.results as { stage: string; n: number; v: number }[]
  const body: Overview = {
    kpis: {
      pipelineValue: Number((pipeline.results[0] as { v: number }).v),
      wonThisMonth: Number((wonThis.results[0] as { v: number }).v),
      wonLastMonth: Number((wonLast.results[0] as { v: number }).v),
      openDeals: Number((openDeals.results[0] as { n: number }).n),
      newContacts: Number((newContacts.results[0] as { n: number }).n),
      tasksDue: Number((tasksDue.results[0] as { n: number }).n),
    },
    revenueSeries: months,
    stageTotals: defaultStages.map((stage) => {
      const row = stageRows.find((r) => r.stage === stage.key)
      return { stage: stage.key, count: Number(row?.n ?? 0), value: Number(row?.v ?? 0) }
    }),
    recentActivity: (activity.results as Record<string, unknown>[]).map(mapActivity),
    upcomingTasks: (tasks.results as Record<string, unknown>[]).map(mapTask),
  }
  return privateJson(c, body)
})

workspace.get('/search', async (c) => {
  const params = new URL(c.req.url).searchParams
  const q = (params.get('q') ?? '').trim()
  const type = params.get('type')
  const db = c.get('db')
  const workspaceId = c.get('workspace').id
  const like = `%${q.replace(/[%_]/g, '')}%`

  // "View all" mode: one record type, paginated, with a total.
  if (type === 'contacts' || type === 'companies' || type === 'deals') {
    const paging = readPaging(params)
    if (q.length < 1) return privateJson(c, { items: [], total: 0, page: 0, pageSize: paging.pageSize, hasMore: false })
    if (type === 'contacts') {
      const [rows, count] = await db.batch([
        db
          .prepare(
            `SELECT c.id, c.first_name, c.last_name, c.email, c.hue, co.name AS company_name
             FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.workspace_id = c.workspace_id
             WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND (c.first_name || ' ' || c.last_name LIKE ? OR c.email LIKE ?)
             ORDER BY c.last_activity_at DESC LIMIT ? OFFSET ?`,
          )
          .bind(workspaceId, like, like, paging.pageSize, paging.offset),
        db
          .prepare(`SELECT COUNT(*) AS n FROM contacts c WHERE c.workspace_id = ? AND c.deleted_at IS NULL AND (c.first_name || ' ' || c.last_name LIKE ? OR c.email LIKE ?)`)
          .bind(workspaceId, like, like),
      ])
      const total = Number((count.results[0] as { n: number }).n)
      return privateJson(c, {
        items: (rows.results as Record<string, unknown>[]).map((r) => ({
          id: r.id,
          name: `${r.first_name} ${r.last_name}`.trim(),
          email: r.email,
          companyName: r.company_name,
          hue: r.hue,
        })),
        total,
        page: paging.page,
        pageSize: paging.pageSize,
        hasMore: paging.offset + rows.results.length < total,
      })
    }
    if (type === 'companies') {
      const [rows, count] = await db.batch([
        db.prepare(`SELECT id, name, domain, industry, hue FROM companies WHERE workspace_id = ? AND deleted_at IS NULL AND name LIKE ? ORDER BY name LIMIT ? OFFSET ?`).bind(workspaceId, like, paging.pageSize, paging.offset),
        db.prepare(`SELECT COUNT(*) AS n FROM companies WHERE workspace_id = ? AND deleted_at IS NULL AND name LIKE ?`).bind(workspaceId, like),
      ])
      const total = Number((count.results[0] as { n: number }).n)
      return privateJson(c, {
        items: rows.results,
        total,
        page: paging.page,
        pageSize: paging.pageSize,
        hasMore: paging.offset + rows.results.length < total,
      })
    }
    const [rows, count] = await db.batch([
      db.prepare(`SELECT id, title, stage, value, updated_at FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND title LIKE ? ORDER BY updated_at DESC LIMIT ? OFFSET ?`).bind(workspaceId, like, paging.pageSize, paging.offset),
      db.prepare(`SELECT COUNT(*) AS n FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND title LIKE ?`).bind(workspaceId, like),
    ])
    const total = Number((count.results[0] as { n: number }).n)
    return privateJson(c, {
      items: (rows.results as Record<string, unknown>[]).map((r) => ({ id: r.id, title: r.title, stage: r.stage, value: r.value, updatedAt: r.updated_at })),
      total,
      page: paging.page,
      pageSize: paging.pageSize,
      hasMore: paging.offset + rows.results.length < total,
    })
  }

  if (q.length < 1) return privateJson(c, { contacts: [], companies: [], deals: [] })
  const [contacts, companies, deals] = await db.batch([
    db
      .prepare(
        `SELECT id, first_name, last_name, email, hue FROM contacts WHERE workspace_id = ? AND (first_name || ' ' || last_name LIKE ? OR email LIKE ?) ORDER BY last_activity_at DESC LIMIT 5`,
      )
      .bind(workspaceId, like, like),
    db.prepare(`SELECT id, name, domain, hue FROM companies WHERE workspace_id = ? AND deleted_at IS NULL AND name LIKE ? ORDER BY name LIMIT 5`).bind(workspaceId, like),
    db.prepare(`SELECT id, title, stage, value FROM deals WHERE workspace_id = ? AND deleted_at IS NULL AND title LIKE ? ORDER BY updated_at DESC LIMIT 5`).bind(workspaceId, like),
  ])
  return privateJson(c, {
    contacts: (contacts.results as Record<string, unknown>[]).map((r) => ({
      id: r.id,
      name: `${r.first_name} ${r.last_name}`.trim(),
      email: r.email,
      hue: r.hue,
    })),
    companies: companies.results,
    deals: deals.results,
  })
})
