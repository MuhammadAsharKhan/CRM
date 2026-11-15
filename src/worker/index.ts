import { Hono } from 'hono'

import { requireUser } from './auth'
import { requireDb } from './db'
import type { AppContext } from './env'
import { fail } from './http'
import { healthSnapshot, reportError, requestContext } from './observability'
import { activities } from './routes/activities'
import { companies } from './routes/companies'
import { contacts } from './routes/contacts'
import { deals } from './routes/deals'
import { files } from './routes/files'
import { members } from './routes/members'
import { tasks } from './routes/tasks'
import { telemetry } from './routes/telemetry'
import { workspace } from './routes/workspace'
import { requirePermission } from './permissions'
import { rateLimit, securityHeaders } from './security'
import { requireWorkspace } from './tenancy'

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

const api = new Hono<AppContext>()
// Identity → schema → workspace → permission. Everything below runs inside a
// resolved workspace with a role the matrix has already checked.
api.use('*', requireUser, requireDb, requireWorkspace, requirePermission, rateLimit)
api.route('/', workspace)
api.route('/contacts', contacts)
api.route('/companies', companies)
api.route('/deals', deals)
api.route('/tasks', tasks)
api.route('/activities', activities)
api.route('/files', files)
api.route('/members', members)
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

export default app
