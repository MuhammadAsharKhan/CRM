# Report 09 — Observability (Master Prompt 1, Step 8)

Date: 2026-11-14 · Status: **done** — 19/19 observability checks pass, earlier steps still green.

## What the step asked for

> Structured JSON logs with requestId and instanceId, with redaction of tokens, emails in error text, and file contents. Add frontend and backend error-reporting hooks (provider-agnostic interface). Extend GET /api/health to include app version, schema version, and DB/storage binding status, with no customer data.

## What changed

| File | Change |
| --- | --- |
| `src/worker/observability.ts` (new) | `log()`, `requestContext` (id + one line per request), `instanceId()`, `healthSnapshot()`, `reportError()` with console + webhook adapters |
| `src/shared/observability.ts` (new) | `redact()`, `redactFields()`, `ErrorReport`, `ErrorReportingAdapter`, `createErrorReporter()` |
| `src/worker/routes/telemetry.ts` (new) | `POST /api/client-errors` — validates, redacts, logs, 204, stores nothing |
| `src/app/lib/reporting.ts` (new) | `installErrorReporting()` for `error` + `unhandledrejection`, dedupe, 5-per-session cap |
| `src/main.tsx` | Installs reporting before render |
| `src/worker/index.ts` | `requestContext` on every request, extended `/api/health`, `reportError` in `onError`, telemetry route |
| `src/worker/security.ts` | Applies `X-Request-Id` on the rebuilt response, so asset responses carry it too |
| `src/worker/env.ts` | `INSTANCE_ID`, `ERROR_REPORT_WEBHOOK`, `Variables.requestId` |
| `vite.config.ts`, `src/globals.d.ts`, `package.json` | `__APP_VERSION__` build-time injection |
| `docs/observability.md`, `docs/decisions.md` D-010 | New docs |
| `scripts/dev/observability-check.mjs` | The checks below |

## Pass / fail — `node scripts/dev/observability-check.mjs`

| # | Check | Result |
| --- | --- | --- |
| 1 | Health `ok` / `status: "ok"` | **PASS** |
| 2 | Health reports app version (`0.1.0`) | **PASS** |
| 3 | Health reports schema version (`5/5` required/applied) | **PASS** |
| 4 | Health reports instance id (`localhost:5280`) | **PASS** |
| 5 | Health reports database, storage and assets binding status | **PASS** (all `ok`) |
| 6 | Health carries `checkedAt` | **PASS** |
| 7 | Health contains no customer data | **PASS** |
| 8 | Health is not cached | **PASS** |
| 9 | Supplied `X-Request-Id` is echoed | **PASS** |
| 10 | Request id generated when absent (UUID) | **PASS** |
| 11 | Request ids unique per request | **PASS** |
| 12 | Malformed request id replaced | **PASS** |
| 13 | Asset responses carry a request id | **PASS** |
| 14 | API error responses carry a request id | **PASS** |
| 15 | Client error report accepted (204) | **PASS** |
| 16 | Oversized client error message (2001 chars) rejected | **PASS** (400) |
| 17 | Empty client error message rejected | **PASS** (400) |
| 18 | Malformed client error body rejected | **PASS** (400) |
| 19 | Cross-origin client error refused | **PASS** (403) |

**Log assertions** (over the dev-server output, which the script can't read itself):

- `client_error` line: `message: "OBS-mwgdrhlm boom for [email] token=[redacted]"`, `stack: "… [email]"` — marker, request id, instance id and userId present.
- Raw email occurrences in the whole log: **0**. Raw token occurrences: **0**.
- Every `event":"request"` line in the log parses as JSON.

**Regressions:** `api-contract` **17/17**, `security-check` **21/21**, `kanban-concurrency` **25/25**, `tsc --noEmit` **0**.

## Bug found and fixed while doing the step

**Asset responses were missing `X-Request-Id`.** Hono's pending headers never merge into the `ASSETS.fetch` response (its headers are immutable), so `/favicon.svg` and every other static file returned without the id while API responses had it. Fixed by setting the header on the rebuilt response inside `securityHeaders`, which every path passes through. Caught by check 13.

## Limitations

- **No log sink beyond the console.** Cloudflare retains `wrangler tail` output briefly; shipping it onward needs Logpush or `ERROR_REPORT_WEBHOOK` (documented, not configured).
- **Redaction is regex-based.** It catches emails, bearer/basic credentials, `token=`/`secret=`/`password=`/`idempotency-key=` and long opaque blobs, but a secret in an unusual shape could slip through. No request bodies, query strings or file contents are logged at all, which bounds the exposure.
- **Client reports are fire-and-forget** — no D1 storage, so history lives only in the log sink; they share the `mutate` rate-limit bucket.
- **No alerting configured.** `/api/health` is the endpoint to point an uptime monitor at; nothing in the repo schedules it.
- **Frontend handlers not exercised in a browser** — the intake endpoint is verified end-to-end by the script, but the `window.onerror` path was not triggered in this environment.
- **Duplicate 5xx lines** (`request` + `error_report`) are intentional; a provider ingesting only `error_report` still sees failures.

## Next step (awaiting permission)

Prompt 1, Step 9 — frontend foundation: lazy-load heavy routes to clear the ~583 kB bundle warning, and loading/empty/error/no-permission states on every widget and list page.
