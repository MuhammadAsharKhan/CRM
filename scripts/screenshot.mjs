// Capture the README screenshots from a running dev server.
//
//   node scripts/screenshot.mjs                       # http://localhost:5173
//   node scripts/screenshot.mjs http://localhost:5174
//   BASE_URL=https://example.workers.dev node scripts/screenshot.mjs
//
// The demo workspace is public and read-only, so no credentials are needed. If
// you point this at a deployment where /demo is disabled, set DEMO_EMAIL and
// DEMO_PASSWORD and the script will sign in through /auth instead.
//
// Exits non-zero on the first page that fails, after writing the ones it could.

import { mkdir, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { chromium } from 'playwright'

const BASE = (process.argv[2] || process.env.BASE_URL || 'http://localhost:5173').replace(/\/$/, '')
const OUT = path.resolve('docs/screenshots')
const EMAIL = process.env.DEMO_EMAIL
const PASSWORD = process.env.DEMO_PASSWORD

const DESKTOP = { width: 1440, height: 900 }
const MOBILE = { width: 390, height: 844 }

/** The app renders pulse skeletons while a query is in flight. */
async function settle(page) {
  await page.waitForLoadState('networkidle').catch(() => {})
  await page
    .waitForFunction(
      () => !document.querySelector('.animate-pulse, [data-skeleton], [aria-busy="true"]'),
      undefined,
      { timeout: 20_000 },
    )
    .catch(() => {})
  await page.waitForTimeout(350)
}

async function shoot(page, name, fullPage = false) {
  const file = path.join(OUT, `${name}.png`)
  await settle(page)
  await page.screenshot({ path: file, fullPage })
  const { size } = await stat(file)
  if (size < 20_000) throw new Error(`${name}.png is ${size} bytes, which means the page was blank`)
  console.log(`${name}.png  ${(size / 1024).toFixed(0)} kB`)
}

async function signIn(page) {
  if (!EMAIL || !PASSWORD) return false
  await page.goto(`${BASE}/auth`, { waitUntil: 'domcontentloaded' })
  await page.fill('input[type="email"]', EMAIL)
  await page.fill('input[type="password"]', PASSWORD)
  await page.click('button[type="submit"]')
  await page.waitForURL((url) => !url.pathname.startsWith('/auth'), { timeout: 20_000 })
  return true
}

const RUN = []

async function step(name, fn) {
  try {
    const result = await fn()
    RUN.push({ name, ok: true })
    return result
  } catch (error) {
    RUN.push({ name, ok: false, error: error instanceof Error ? error.message : String(error) })
    return null
  }
}

async function main() {
  await mkdir(OUT, { recursive: true })

  const browser = await chromium.launch()
  const context = await browser.newContext({ viewport: DESKTOP, colorScheme: 'light' })
  const page = await context.newPage()

  const signedIn = await step('sign-in', () => signIn(page))
  const authed = signedIn ?? false
  const prefix = authed ? '' : '/demo'

  await page.goto(`${BASE}${prefix || '/'}`, { waitUntil: 'domcontentloaded' }).catch(() => {})
  if (!authed) await page.waitForURL(/\/demo/, { timeout: 15_000 }).catch(() => {})

  await step('overview', async () => {
    await page.goto(`${BASE}${prefix}/overview`, { waitUntil: 'domcontentloaded' })
    await shoot(page, 'overview')
  })

  await step('contacts', async () => {
    await page.goto(`${BASE}${prefix}/contacts`, { waitUntil: 'domcontentloaded' })
    await shoot(page, 'contacts')
  })

  await step('deal-board', async () => {
    await page.goto(`${BASE}${prefix}/deals`, { waitUntil: 'domcontentloaded' })
    await shoot(page, 'deal-board')
  })

  await step('contact-detail', async () => {
    await page.goto(`${BASE}${prefix}/contacts`, { waitUntil: 'domcontentloaded' })
    await settle(page)
    // Rows navigate onClick from a <tr>, so click the first body row.
    const row = page.locator('tbody tr').first()
    try {
      await row.waitFor({ state: 'visible', timeout: 15_000 })
    } catch {
      throw new Error('no contact row to open (the list rendered empty)')
    }
    await row.click()
    await page.waitForURL(/\/contacts\/[^/]+$/, { timeout: 15_000 })
    // The detail page shows a spinner until its own queries land.
    await page
      .waitForFunction(() => !document.querySelector('.animate-spin, .animate-pulse'), undefined, { timeout: 20_000 })
      .catch(() => {})
    await shoot(page, 'contact-detail')
  })

  await step('settings', async () => {
    await page.goto(`${BASE}${prefix}/settings`, { waitUntil: 'domcontentloaded' })
    await shoot(page, 'settings')
  })

  const mobile = await browser.newContext({ viewport: MOBILE, colorScheme: 'light' })
  const phone = await mobile.newPage()
  await step('overview-mobile', async () => {
    await phone.goto(`${BASE}${prefix}/overview`, { waitUntil: 'domcontentloaded' })
    await shoot(phone, 'overview-mobile')
  })

  await browser.close()

  const files = (await readdir(OUT)).filter((name) => name.endsWith('.png'))
  console.log(`\n${files.length} screenshot(s) in ${path.relative(process.cwd(), OUT)}`)

  const failed = RUN.filter((entry) => !entry.ok)
  if (failed.length > 0) {
    console.error(`\n${failed.length} step(s) failed:`)
    for (const entry of failed) console.error(`  ${entry.name}: ${entry.error}`)
    process.exit(1)
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
