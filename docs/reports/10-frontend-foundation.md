# Report 10 — Frontend foundation (Master Prompt 1, Step 9)

Date: 2026-11-14 · Status: **done** — 55/55 state checks pass, bundle warning gone, earlier steps still green.

## What the step asked for

> Lazy-load heavy routes to fix the ~583 kB bundle warning. Add loading, empty, error, and no-permission states to every dashboard widget and list page (reusing ui.tsx primitives).

Also in this turn, from the request: stop logging every static asset request.

## What changed

| File | Change |
| --- | --- |
| `src/app/App.tsx` | `React.lazy` for all nine routes, one `<Suspense>` with a centered spinner fallback |
| `src/app/components/ui.tsx` | New `ErrorState` (401/403 → no-access, 404 → not-found, otherwise retryable failure) and a `compact` variant of `EmptyState` |
| `src/app/lib/activity.tsx` (new) | Activity icon map moved out of `pages/Overview` so lazy chunks do not pull the page in |
| `src/app/pages/Overview.tsx` | Each of the five widgets (KPIs, revenue, by stage, recent activity, up next) has loading, empty and error branches; revenue and stage get real empty copy |
| `src/app/pages/{Contacts,Companies,Tasks,SearchResults}.tsx` | Error branch before the empty branch, retry wired to `refetch` |
| `src/app/pages/{ContactDetail,CompanyDetail}.tsx` | Failure renders a not-found/failed panel instead of a permanent spinner |
| `src/app/pages/Deals.tsx` | Board and list failures share one panel, empty columns say "No deals", drawer shows loading/failure states |
| `src/app/pages/Settings.tsx` | Blank `return null` replaced with skeleton and error states |
| `src/app/components/records.tsx` | Activity feed empty state uses `EmptyState` |
| `src/worker/observability.ts` | `request` log lines are written for `/api/*` only |
| `scripts/dev/ui-states-check.mjs` (new) | The static checks below |
| `scripts/dev/security-check.mjs` | Burst raised to 125 so the limiter check cannot straddle a window reset |

## Pass / fail — `node scripts/dev/ui-states-check.mjs`: 55/55

| Group | Checks | Result |
| --- | --- | --- |
| Each of 9 pages has a loading state | 9 | **PASS** |
| Empty state (Settings exempt: no collection) | 9 | **PASS** |
| Error state on every page | 9 | **PASS** |
| Every route lazy-loaded | 9 | **PASS** |
| Overview: every widget has its own error branch | 1 (5 branches found) | **PASS** |
| `ErrorState` maps 401/403 → no access, 404 → not found, offers retry | 3 | **PASS** |
| No page returns a blank screen when data is missing | 9 | **PASS** |
| Detail/board/settings pages check the error before the loading guard | 4 | **PASS** |
| All routes lazy + Suspense fallback | 2 | **PASS** |

## Bundle

| | Before | After |
| --- | --- | --- |
| Entry chunk | ~583 kB (warning) | **474 kB** (151.99 kB gzip) |
| Route chunks | none | Deals 60.80, Overview 10.19, ContactDetail 7.60, Contacts 6.68, CompanyDetail 6.55, Settings 4.96, Tasks 4.15, Companies 3.39, SearchResults 3.38 kB |
| Shared chunks | — | forms 13.29, records 6.70, activity 2.04 kB |
| `Some chunks are larger than 500 kB` warning | present | **gone** (`grep -c` → 0) |

## Runtime smoke (dev server, Chromium)

- `/`, `/deals`, `/settings` loaded; the lazy chunks (`Deals.tsx`, `records.tsx`, `forms.tsx`, dnd-kit) all returned 200.
- Console: no errors or warnings beyond Vite's connect and the React DevTools notice.
- `/api/me`, `/api/deals?perStage=60`, `/api/companies`, `/api/contacts` returned 200.

## Asset logging

- `/favicon.svg` now produces **0** `"path":"/favicon.svg"` lines; `/api/overview` still produces its line. Request ids remain on every response.

## Regressions

`observability-check` **19/19**, `security-check` **21/21**, `api-contract` **17/17**, `kanban-concurrency` **25/25**, `tsc --noEmit` **0**, `vite build` **0**.

## Bugs found while doing the step

1. **Settings rendered a blank page** while `/api/me` was loading or failing (`if (!me) return null`). Replaced with a skeleton and an error panel.
2. **The rate-limit check was flaky at window boundaries** — a 62-request burst could split across two fixed windows and never overflow, so it intermittently reported "0 × 429". Raised to 125 requests, which guarantees one of the two windows overflows; the limiter itself was always correct.
3. **`activityIcon` lived in `pages/Overview`**, which `records.tsx` imported — every lazy chunk would have pulled the Overview page in with it. Moved to `lib/activity.tsx`.

## Limitations

- **No-permission states are wired but unreachable today**: the app has no accounts or roles, so a 403 can only come from the same-origin guard. The state exists and is tested at the component level; real roles arrive with Prompt 2.
- **States were verified statically and by page load, not by forcing failures in the browser** — I did not intercept API calls to render the error/empty UI.
- **Bundle is reduced, not minimal**: 474 kB entry still carries React, React Router and React Query. Splitting vendors or deferring the command palette would trim more; not done here.
- Deals fetches the list query even in board view (pre-existing), so the board still warms both queries.

## Next step (awaiting permission)

Prompt 1, Step 10 — tests and CI: authentication states, CRUD for every record, relationship validation, upload rules, validation boundaries, pagination/sort/filter correctness, concurrent ordering, a migration test on a seeded copy, and a CI workflow running typecheck, build, tests and the vulnerability scan.
