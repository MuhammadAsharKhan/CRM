# Observability

Date: 2026-11-14 · Covers: request ids, structured logs, `/api/health`, error reporting.

## Request ids

Every request gets one id, without exception:

- A proxy-supplied `X-Request-Id` is reused when it matches `[A-Za-z0-9._:-]{8,64}`; anything else (too long, spaces, markup) is replaced with a fresh UUID rather than logged verbatim.
- The id is returned on the response as `X-Request-Id`, including asset and error responses, so a user can quote it and you can find the exact line.
- `api.ts` callers and the client error report can pass it along; the server-side log line is the join key between a browser error and the request that caused it.

## Log format

One JSON object per line, written to stdout/stderr (`console.log`/`warn`/`error`), which is what `wrangler tail`, Logpush and `grep` all consume.

Only `/api/*` requests are logged. Static assets and the HTML shell are served constantly and would bury the API traffic; they still return `X-Request-Id`, they just do not get a line each.

```json
{"level":"info","event":"request","ts":"2026-11-14T12:26:31.585Z","requestId":"018e293e-...","instanceId":"localhost:5280","appVersion":"0.1.0","method":"GET","path":"/favicon.svg","status":200,"durationMs":2}
```

| Field | Meaning |
| --- | --- |
| `level` | `info` for <400, `warn` for 4xx, `error` for 5xx |
| `event` | `request`, `client_error`, `error_report` |
| `requestId` | The id above |
| `instanceId` | `INSTANCE_ID` var, else the request host, else `local` |
| `appVersion` | Injected at build time from `package.json` (`__APP_VERSION__`) |
| `method`, `path`, `status`, `durationMs` | Request facts; query strings are deliberately not logged |
| `userId` | Workspace owner (`local-user` today); absent when the request was refused before auth |
| `rateLimited` | `true` when the response was a 429 |

Client errors add `source: "client"`, `route`, `clientRequestId`, redacted `message` and `stack`. Worker 500s add `source: "worker"`.

## Redaction

Redaction happens in `redact()` (`src/shared/observability.ts`) before anything is written or forwarded, and applies to every string field:

- email addresses → `[email]`
- `Authorization`/`Bearer`/`Basic` credentials → `[redacted]`
- `api_key=`, `token=`, `secret=`, `password=`, `idempotency-key=` values → `[redacted]`
- any 64+ character opaque blob → `[blob]`
- every value is capped (500 chars generally, 1000 in logs, 4000 for stacks)

File contents are never logged: only ids, sizes and sniffed MIME types appear in file routes' logs.

## `GET /api/health`

Public, never cached, metadata only — no customer rows, counts or ids.

```json
{
  "ok": true,
  "status": "ok",
  "appVersion": "0.1.0",
  "instanceId": "localhost:5280",
  "schemaVersion": 5,
  "appliedSchemaVersion": 5,
  "checkedAt": "2026-11-14T12:27:01.000Z",
  "checks": {
    "database": { "status": "ok" },
    "storage": { "status": "ok" },
    "assets": { "status": "ok" }
  }
}
```

- `status` is `ok`, `degraded` (a binding answers but is unhealthy, e.g. `migration_required`) or `setup_required` (a binding is absent).
- Database is probed with `SELECT MAX(version) FROM schema_migrations`; storage with a `head` on a key that must not exist (proves the bucket answers without writing); assets with a binding-presence check.
- Alerting: a failed request, `ok: false`, or `appliedSchemaVersion < schemaVersion` is the set worth paging on. Nothing is scheduled by this repo — wire an uptime monitor to this endpoint.

## Error reporting

`src/shared/observability.ts` defines the seam:

```ts
interface ErrorReportingAdapter { name: string; capture(report: ErrorReport): void | Promise<void> }
```

- **Worker:** `reportError()` runs the console adapter (structured `error_report` line) plus, when `ERROR_REPORT_WEBHOOK` is set, a JSON POST to that URL (3 s timeout, via `waitUntil`, failures swallowed). Swapping in Sentry/Honeycomb means adding an adapter, not editing routes.
- **Browser:** `installErrorReporting()` in `src/main.tsx` hooks `error` and `unhandledrejection` and posts to `POST /api/client-errors`, which redacts and logs. Deduplicated by message+stack, capped at 5 reports per session, `AbortError` ignored, and the reporting call itself can never throw.

## Checking it

```bash
npm run dev -- --port 5280 --strictPort
node scripts/dev/observability-check.mjs   # 19 checks
grep '"event":"request"' dev.log | tail     # structured lines
```
