#!/usr/bin/env node
/**
 * Step 9 checks: every page has loading, empty and error rendering, the error
 * state understands 401/403/404, and every route is lazy-loaded.
 *
 *   node scripts/dev/ui-states-check.mjs
 *
 * This is a source-level check; bundle splitting is verified by `npm run build`.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

const pagesDir = 'src/app/pages'
const pages = readdirSync(pagesDir).filter((file) => file.endsWith('.tsx'))
const app = readFileSync('src/app/App.tsx', 'utf8')
const ui = readFileSync('src/app/components/ui.tsx', 'utf8')

for (const file of pages) {
  const source = readFileSync(join(pagesDir, file), 'utf8')
  const name = file.replace('.tsx', '')
  const loading = /<Skeleton|<Spinner/.test(source)
  const empty = /<EmptyState/.test(source) || /No .* yet|length === 0|No deals/.test(source)
  const failure = /<ErrorState/.test(source)
  check(`${name}: loading state`, loading)
  // Settings renders forms and status, never a collection, so it has nothing to empty.
  check(`${name}: ${name === 'Settings' ? 'no collection to empty (n/a)' : 'empty state'}`, name === 'Settings' ? true : empty)
  check(`${name}: error state`, failure)
  check(`${name}: route is lazy-loaded`, new RegExp(`lazy\\(\\(\\) => import\\('\\./pages/${name}'\\)`).test(app))
}

// The overview's five widgets each need their own error branch, not one page-level one.
const overview = readFileSync(join(pagesDir, 'Overview.tsx'), 'utf8')
check('Overview: every widget has an error branch', (overview.match(/<ErrorState/g) ?? []).length >= 5, `${(overview.match(/<ErrorState/g) ?? []).length} error states`)

// Permission and not-found messaging live in one component.
check('ErrorState maps 401/403 to a no-access message', /status === 401 \|\| status === 403/.test(ui) && /No access/.test(ui))
check('ErrorState maps 404 to a not-found message', /status === 404/.test(ui) && /notFoundTitle/.test(ui))
check('ErrorState offers a retry for transient failures', /Try again/.test(ui) && /onRetry/.test(ui))

// No page may bypass the shared state components when a query fails.
for (const file of pages) {
  const source = readFileSync(join(pagesDir, file), 'utf8')
  const usesQuery = /use[A-Z][A-Za-z]+\(/.test(source)
  if (!usesQuery) continue
  const blankReturn = /if \(!data\) return null/.test(source)
  check(`${file.replace('.tsx', '')}: no blank screen when data is missing`, !blankReturn)
}

// Detail routes must not stay on a spinner forever once the query fails.
for (const file of ['ContactDetail.tsx', 'CompanyDetail.tsx', 'Deals.tsx', 'Settings.tsx']) {
  const source = readFileSync(join(pagesDir, file), 'utf8')
  check(`${file.replace('.tsx', '')}: checks the error before the loading guard`, source.indexOf('if (error)') < source.indexOf('if (isLoading') || /failure \?/.test(source))
}

const lazyCount = (app.match(/lazy\(\(\) => import/g) ?? []).length
check('all routes are lazy-loaded', lazyCount === pages.length, `${lazyCount} lazy / ${pages.length} pages`)
check('a Suspense fallback is rendered', /<Suspense fallback=/.test(app))

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
