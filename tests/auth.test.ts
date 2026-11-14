import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { LOCAL_USER, isSameOriginRequest, requireUser } from '../src/worker/auth'
import type { AppContext, Env } from '../src/worker/env'

const ORIGIN = 'http://localhost:5173'

test('every request is handled as the single workspace owner', async () => {
  const app = new Hono<AppContext>()
  app.use('*', requireUser)
  app.all('*', (c) => c.json({ user: c.get('user').sub }))

  const response = await app.request(`${ORIGIN}/private`, {}, {} as Env)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ user: LOCAL_USER.sub })
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
})

test('mutations must come from the same origin', async () => {
  const app = new Hono<AppContext>()
  app.use('*', requireUser)
  app.all('*', (c) => c.json({ ok: true }))

  for (const origin of ['https://foreign.example', 'null', '']) {
    const response = await app.request(
      `${ORIGIN}/private`,
      { method: 'POST', headers: { Origin: origin } },
      {} as Env,
    )
    expect(response.status).toBe(403)
  }

  const own = await app.request(
    `${ORIGIN}/private`,
    { method: 'POST', headers: { Origin: ORIGIN } },
    {} as Env,
  )
  expect(own.status).toBe(200)
})

test('same-origin detection compares against the request url', () => {
  expect(isSameOriginRequest(new Request(`${ORIGIN}/api`, { headers: { Origin: ORIGIN } }))).toBe(true)
  expect(
    isSameOriginRequest(new Request(`${ORIGIN}/api`, { headers: { Origin: 'https://other.example' } })),
  ).toBe(false)
  expect(isSameOriginRequest(new Request(`${ORIGIN}/api`))).toBe(false)
})
