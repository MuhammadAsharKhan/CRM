// Month boundaries follow the workspace timezone. The pure helpers are pinned
// to fixed instants around a month boundary; the API test proves the dashboard
// uses the stored zone end to end.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { createHarness } from './support/worker.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const scratch = mkdtempSync(join(tmpdir(), 'crm-timezone-'))

let time

before(async () => {
  const { build } = await import('esbuild')
  const outfile = join(scratch, 'time.mjs')
  await build({
    entryPoints: [join(root, 'src/worker/time.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
  })
  time = await import(pathToFileURL(outfile).href)
})

after(() => rmSync(scratch, { recursive: true, force: true }))

const label = (monthKey) => {
  const [year, month] = monthKey.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en', { month: 'short', timeZone: 'UTC' })
}

test('a UTC+14 workspace is already in the next month while UTC is not', () => {
  // 2026-11-30 12:00 UTC is 2026-12-01 02:00 in Kiritimati (UTC+14).
  const instant = Date.UTC(2026, 10, 30, 12, 0, 0)
  assert.equal(time.dateKeyInZone(instant, 'UTC'), '2026-11-30')
  assert.equal(time.dateKeyInZone(instant, 'Pacific/Kiritimati'), '2026-12-01')
  assert.equal(time.monthKeyInZone(instant, 'UTC'), '2026-11')
  assert.equal(time.monthKeyInZone(instant, 'Pacific/Kiritimati'), '2026-12')

  // Local midnight on 1 December in Kiritimati is 2026-11-30T10:00Z.
  assert.equal(time.startOfMonthUtc(instant, 'Pacific/Kiritimati'), Date.UTC(2026, 10, 30, 10, 0, 0))
})

test('a UTC-8 workspace is still in the previous month while UTC is not', () => {
  // 2026-12-01 02:00 UTC is 2026-11-30 18:00 in Los Angeles (UTC-8).
  const instant = Date.UTC(2026, 11, 1, 2, 0, 0)
  assert.equal(time.monthKeyInZone(instant, 'UTC'), '2026-12')
  assert.equal(time.monthKeyInZone(instant, 'America/Los_Angeles'), '2026-11')
  // 1 November 2026 is still on PDT (UTC-7), so local midnight is 07:00Z.
  assert.equal(time.startOfMonthUtc(instant, 'America/Los_Angeles'), Date.UTC(2026, 10, 1, 7, 0, 0))
})

test('DST transitions keep local midnight at midnight', () => {
  // Europe/Berlin is UTC+1 in winter and UTC+2 in summer.
  const winter = Date.UTC(2026, 0, 15, 12, 0, 0)
  const summer = Date.UTC(2026, 6, 15, 12, 0, 0)
  assert.equal(time.startOfMonthUtc(winter, 'Europe/Berlin'), Date.UTC(2025, 11, 31, 23, 0, 0))
  assert.equal(time.startOfMonthUtc(summer, 'Europe/Berlin'), Date.UTC(2026, 5, 30, 22, 0, 0))
})

test('the six-month window is contiguous and crosses the year boundary', () => {
  assert.deepEqual(time.recentMonthKeys('2026-02', 6), ['2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02'])
  assert.deepEqual(time.recentMonthKeys('2026-12', 2), ['2026-11', '2026-12'])
  assert.deepEqual(time.recentMonthKeys('2026-01', 2), ['2025-12', '2026-01'])
  assert.equal(time.monthLabel('2026-12'), 'Dec')
  assert.equal(time.monthLabel('2026-01'), 'Jan')
})

test('timezone validation accepts IANA zones only', () => {
  assert.equal(time.isValidTimeZone('Europe/Berlin'), true)
  assert.equal(time.isValidTimeZone('UTC'), true)
  assert.equal(time.isValidTimeZone('Pacific/Kiritimati'), true)
  assert.equal(time.isValidTimeZone('Mars/Olympus_Mons'), false)
  assert.equal(time.isValidTimeZone(''), false)
})

test('the dashboard buckets wins by the workspace timezone', async () => {
  const h = await createHarness()
  const me = await h.me()

  const patched = await h.request('/workspace', {
    method: 'PATCH',
    json: { name: me.workspace.name, timezone: 'Pacific/Kiritimati' },
  })
  assert.equal(patched.status, 200, JSON.stringify(patched.body))

  const after = await h.me()
  assert.equal(after.workspace.timezone, 'Pacific/Kiritimati', 'the zone is stored, not just echoed')

  // "Today" as the workspace's own calendar sees it (independent of the Worker).
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Pacific/Kiritimati',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date())
  const monthKey = today.slice(0, 7)

  const won = await h.request('/deals', {
    method: 'POST',
    json: { title: 'Kiritimati win', value: 4321, stage: 'won', closeDate: today },
  })
  assert.equal(won.status, 201, JSON.stringify(won.body))

  const overview = await h.request('/overview')
  assert.equal(overview.status, 200)
  assert.ok(
    overview.body.kpis.wonThisMonth >= 4321,
    `wonThisMonth ${overview.body.kpis.wonThisMonth} should include the deal closed ${today}`,
  )
  const series = overview.body.revenueSeries
  assert.equal(series.length, 6)
  assert.equal(series[series.length - 1].label, label(monthKey), 'the last bar is the workspace’s current month')
  assert.ok(series[series.length - 1].value >= 4321)
})
