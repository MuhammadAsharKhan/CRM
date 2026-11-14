import { Hono } from 'hono'

import { requireUser } from './auth'
import { requireDb } from './db'
import { rateLimit, securityHeaders } from './security'
import type { AppContext } from './env'
import { fail } from './http'
import { activities } from './routes/activities'
import { companies } from './routes/companies'
import { contacts } from './routes/contacts'
import { deals } from './routes/deals'
import { files } from './routes/files'
import { tasks } from './routes/tasks'
import { workspace } from './routes/workspace'

const app = new Hono<AppContext>()

// Headers are applied to every response, including assets and downloads.
app.use('*', securityHeaders)

app.get('/api/health', (c) => c.json({ ok: true }))

const api = new Hono<AppContext>()
api.use('*', requireUser, requireDb, rateLimit)
api.route('/', workspace)
api.route('/contacts', contacts)
api.route('/companies', companies)
api.route('/deals', deals)
api.route('/tasks', tasks)
api.route('/activities', activities)
api.route('/files', files)
app.route('/api', api)

app.onError((error, c) => {
  console.error(error)
  return fail(c, 'internal_error', 'Something went wrong.', 500)
})

app.notFound((c) =>
  c.req.path.startsWith('/api/')
    ? fail(c, 'not_found', 'Not found.', 404)
    : c.env.ASSETS.fetch(c.req.raw),
)

export default app
