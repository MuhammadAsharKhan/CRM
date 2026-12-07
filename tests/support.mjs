// Helpers shared by the node:test suites. The suite talks to a running dev
// server (scripts/test.mjs starts one) and cleans up everything it creates.
//
// Every request carries an emulator Firebase ID token: the API has no anonymous
// mode, so a suite that forgot one would fail with 401 — which is the point.
import { DEFAULT_USER, authHeader, makeIdToken } from './support/token.mjs'

export const BASE = process.env.CRM_URL ?? 'http://localhost:5280'
const caller = { user: DEFAULT_USER }

/** The account subsequent `api()` calls act as. */
export function actAs(user) {
  caller.user = user ?? DEFAULT_USER
  return caller.user
}

/** A second account, for cross-workspace assertions. */
export function userFixture(overrides = {}) {
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  return {
    uid: `user-${stamp}`,
    email: `user-${stamp}@example.test`,
    name: `User ${stamp}`,
    ...overrides,
  }
}

export const originHeaders = { origin: BASE, referer: `${BASE}/` }
export const getOriginHeaders = () => originHeaders

let counter = 0
export function mark(prefix = 'TT') {
  counter += 1
  return `${prefix}-${Date.now().toString(36)}-${counter}-${Math.random().toString(36).slice(2, 6)}`
}

const created = { files: [], tasks: [], deals: [], contacts: [], companies: [] }

export function track(kind, id) {
  if (!id) throw new Error(`track(${kind}) needs an id`)
  created[kind].push(id)
  return id
}

/** DELETE in dependency order: attachments, tasks, deals, people, companies. */
export async function cleanup() {
  for (const kind of ['files', 'tasks', 'deals', 'contacts', 'companies']) {
    for (const id of created[kind].splice(0)) {
      await api(`/${kind}/${id}`, { method: 'DELETE' }).catch(() => undefined)
    }
  }
}

/**
 * `api(path, init)` acts as the current caller. Pass `token` to override the
 * Authorization header (or `token: null` to send none at all).
 */
export async function api(path, init = {}) {
  const { json, headers, form, token, ...rest } = init
  const authorization = token === null ? {} : token ? { authorization: `Bearer ${token}` } : authHeader(caller.user)
  const response = await fetch(`${BASE}/api${path}`, {
    ...rest,
    headers: {
      accept: 'application/json',
      ...(json !== undefined ? { 'content-type': 'application/json' } : {}),
      ...authorization,
      ...(form ? {} : getOriginHeaders()),
      ...(headers ?? {}),
    },
    body: json !== undefined ? JSON.stringify(json) : form ?? rest.body,
  })
  let body = null
  if (response.status !== 204) {
    try {
      body = await response.json()
    } catch {
      /* no json body */
    }
  }
  return { status: response.status, body, headers: response.headers }
}

/** Authorization header for the current caller, for raw `fetch` calls. */
export const currentAuthHeaders = () => authHeader(caller.user)

/** One request as a specific account, without changing the current caller. */
export function apiAs(user, path, init = {}) {
  return api(path, { ...init, token: makeIdToken(user) })
}

export async function upload(path, { bytes, name, type, fields = {} }, method = 'POST') {
  const form = new FormData()
  form.set('file', new File([bytes], name, { type }))
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return api(path, { method, form, headers: getOriginHeaders() })
}

/** A real 1×1 PNG, so sniffing sees PNG magic bytes. */
export function pngBytes() {
  return Uint8Array.from(
    atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
    (ch) => ch.charCodeAt(0),
  )
}

export const textBytes = (text) => new TextEncoder().encode(text)

export async function createContact(extra = {}) {
  const result = await api('/contacts', { method: 'POST', json: { firstName: mark('Person'), ...extra } })
  if (result.status !== 201) throw new Error(`contact fixture failed: ${result.status} ${JSON.stringify(result.body)}`)
  return track('contacts', result.body.contact.id)
}

export async function createCompany(extra = {}) {
  const result = await api('/companies', { method: 'POST', json: { name: mark('Company'), ...extra } })
  if (result.status !== 201) throw new Error(`company fixture failed: ${result.status} ${JSON.stringify(result.body)}`)
  return track('companies', result.body.company.id)
}

export async function createDeal(extra = {}) {
  const result = await api('/deals', { method: 'POST', json: { title: mark('Deal'), ...extra } })
  if (result.status !== 201) throw new Error(`deal fixture failed: ${result.status} ${JSON.stringify(result.body)}`)
  return track('deals', result.body.deal.id)
}

export async function createTask(extra = {}) {
  const result = await api('/tasks', { method: 'POST', json: { title: mark('Task'), ...extra } })
  if (result.status !== 201) throw new Error(`task fixture failed: ${result.status} ${JSON.stringify(result.body)}`)
  return track('tasks', result.body.task.id)
}
