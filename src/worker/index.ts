import { Hono } from 'hono'

import { requireAuth } from './auth'
import { requireDb } from './db'
import type { AppContext, Env } from './env'
import { fail } from './http'
import { healthSnapshot, reportError, requestContext } from './observability'
import { recordMutations } from './audit'
import { activities } from './routes/activities'
import { ai } from './routes/ai'
import { auditRoutes } from './routes/audit'
import { companies } from './routes/companies'
import { contacts } from './routes/contacts'
import { customFields } from './routes/custom-fields'
import { data } from './routes/data'
import { deals } from './routes/deals'
import { demo } from './routes/demo'
import { emailTemplates } from './routes/email-templates'
import { notifications } from './routes/notifications'
import { publicShare, shareLinks, sharePage } from './routes/share-links'
import { sequences } from './routes/sequences'
import { webhooks } from './routes/webhooks'
import { duplicates } from './routes/duplicates'
import { files } from './routes/files'
import { forecast, goals } from './routes/forecast'
import { leadFormPage, leadForms, publicForms } from './routes/forms'
import { acceptInvitation, invitations, publicInvitations } from './routes/invitations'
import { members } from './routes/members'
import { pipelines } from './routes/pipelines'
import { tasks } from './routes/tasks'
import { telemetry } from './routes/telemetry'
import { usage } from './routes/usage'
import { workspace } from './routes/workspace'
import { platform } from './routes/platform'
import { analytics } from './routes/analytics'
import { segments } from './routes/segments'
import { tours } from './routes/tours'
import { trash } from './routes/trash'
import { enforceKillSwitch, requirePlatformAdmin } from './platform'
import { enforceRecordCapacity, trackUsage } from './limits'
import { requirePermission } from './permissions'
import { runScheduled } from './scheduled'
import { rateLimit, securityHeaders } from './security'

const app = new Hono<AppContext>()

// Header merge happens outermost, after every other middleware has run.
app.use('*', securityHeaders)
// Assigns the request id and writes one structured log line per request.
app.use('*', requestContext)

// Public: version, schema version and binding status only — never customer data.
app.get('/api/health', async (c) => {
  c.header('Cache-Control', 'private, no-store')
  return c.json(await healthSnapshot(c))
})

// Public: the invitee has not signed in yet, so this route deliberately sits in
// front of the authenticated API. It exposes only the workspace name and the
// inviter's name — never members, data or the token hash.
app.route('/api/invitations', publicInvitations)
// Accepting needs a verified identity but no role in the target workspace, so it
// sits in front of the permission-guarded group.
app.route('/api/invitations', acceptInvitation)

// Public: the read-only demo. It resolves its own fixed workspace and refuses
// every mutation, so a visitor can explore before creating an account.
app.route('/api/demo', demo)

// Public: a web-to-lead form. The slug names the workspace, and the handler
// writes a contact (and optionally a deal) inside it.
app.route('/api/public/forms', publicForms)
app.get('/f/:slug', leadFormPage)

// The control plane. Deliberately outside requireAuth/requirePermission: an
// operator is not acting as a member of anybody's workspace, and any refusal
// (no token, wrong person, allowlisted IP missing) is a 404 so the surface is
// invisible to tenants.
app.use('/api/platform/*', requireDb, requirePlatformAdmin)
app.route('/api/platform', platform)

// Public: a shared record. The token is random and only its hash is stored, so
// the URL is the credential; no session and no workspace id are consulted.
app.use('/api/public/share/*', requireDb)
app.route('/api/public/share', publicShare)
app.use('/s/*', requireDb)
app.get('/s/:token', sharePage)

const api = new Hono<AppContext>()
// Schema → identity (verified Firebase token) → workspace → permission.
// Everything below runs inside a resolved workspace with a role the matrix has
// already checked; no route reads a workspace or user id from the client.
api.use('*', requireDb, requireAuth, requirePermission, rateLimit)
// The operator's kill switch pauses only the expensive paths (AI, imports, email
// sequences); cheap reads and ordinary writes keep working.
api.use('*', enforceKillSwitch)
// After the guard: one audit row (and any webhook deliveries) per successful
// mutation, written in one place so no route can forget to log.
api.use('*', enforceRecordCapacity)
api.use('*', recordMutations)
// Counts the request and its write after the handler succeeded (reads sampled).
api.use('*', trackUsage)
api.route('/', workspace)
api.route('/usage', usage)
api.route('/contacts', contacts)
api.route('/companies', companies)
api.route('/deals', deals)
api.route('/tasks', tasks)
api.route('/activities', activities)
api.route('/files', files)
api.route('/members', members)
api.route('/invitations', invitations)
api.route('/custom-fields', customFields)
api.route('/pipelines', pipelines)
api.route('/lead-forms', leadForms)
api.route('/email-templates', emailTemplates)
api.route('/sequences', sequences)
api.route('/notifications', notifications)
api.route('/forecast', forecast)
api.route('/goals', goals)
api.route('/audit', auditRoutes)
api.route('/share-links', shareLinks)
api.route('/webhooks', webhooks)
api.route('/ai', ai)
// Import/export and duplicate detection both live at the API root: their paths
// already carry the entity (/import/contacts, /export/deals.csv, /merge).
api.route('/', data)
api.route('/', duplicates)
api.route('/analytics', analytics)
api.route('/segments', segments)
api.route('/trash', trash)
api.route('/tours', tours)
api.route('/client-errors', telemetry)
app.route('/api', api)

app.onError((error, c) => {
  reportError(c, {
    source: 'worker',
    message: error.message || error.name || 'Unknown error',
    stack: error.stack,
    route: new URL(c.req.url).pathname,
    level: 'error',
  })
  return fail(c, 'internal_error', 'Something went wrong.', 500)
})

app.notFound((c) =>
  c.req.path.startsWith('/api/')
    ? fail(c, 'not_found', 'Not found.', 404)
    : c.env.ASSETS.fetch(c.req.raw),
)

// Scheduled handler for `triggers.crons` in wrangler.jsonc. The pattern decides
// the job: cadence steps every 15 minutes, deal rotting at 07:00, and the demo
// reset at 03:00. Each job logs a structured line and is safe to re-run.
export default {
  fetch: app.fetch,
  scheduled: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => {
    ctx.waitUntil(runScheduled(controller.cron, env))
  },
}
