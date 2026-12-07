# Report 08 — Security hardening (Master Prompt 1, Step 7)

Date: 2026-11-14 · Status: **done** — 21/21 security checks pass, earlier steps still green, audit clean.

## What the step asked for

> Review same-origin checks, cookies, CORS, CSP and security headers; fix gaps. Add rate limiting for sign-in, mutations, search, uploads and expensive reports on a Cloudflare-viable mechanism (record the choice). Files: server-side size limits, MIME by magic bytes, server-generated keys, nosniff and safe Content-Disposition; document the malware-scanning decision. Add a dependency/vulnerability scan wired into CI. Write `docs/threat-model.md` and `docs/incident-response.md`.

## What changed

| File | Change |
| --- | --- |
| `src/worker/security.ts` | `securityHeaders` on every response; `consume()` + `rateLimit` middleware (D1 fixed window) |
| `migrations/0005_rate_limits.sql` | `rate_limits(owner_sub, bucket, window_start, count)` + index |
| `src/worker/db.ts` | `SCHEMA_VERSION = 5` |
| `src/worker/file-type.ts` | Magic-byte sniffing for PNG/JPEG/GIF/WebP/PDF/ZIP/text/csv |
| `src/worker/routes/files.ts` | Sniffed MIME is authoritative; declared image that is not an image is refused; non-images forced to `attachment` |
| `src/worker/index.ts` | `securityHeaders` before all routes; `rateLimit` after auth/db |
| `src/shared/errors.ts` | `rate_limited` code |
| `scripts/security-audit.mjs` + `npm run audit` | OSV scan over installed versions, fails on HIGH/CRITICAL |
| `.github/workflows/security.yml` | typecheck + build + audit on push/PR |
| `docs/threat-model.md`, `docs/incident-response.md` | New |
| `docs/decisions.md` | D-008 (rate limiting), D-009 (uploads/malware) |
| `scripts/dev/security-check.mjs` | The checks below |

## Decisions in brief

- **Rate limiting:** D1 fixed-window counters, one `INSERT … ON CONFLICT … RETURNING count` per request. No Durable Objects or KV to provision, atomic enough that parallel requests cannot all pass, and it degrades to a 500 only if D1 is down (the app is already down then). Limits: mutate 300/min, search 120/min, overview 60/min, upload 30/min. **There is no sign-in endpoint**, so no sign-in bucket exists — that arrives with Prompt 2.
- **Cookies/CORS:** the app sets no cookies at all (no sessions), and the Worker emits no `Access-Control-Allow-*` headers, so browsers cannot read cross-origin responses. Mutations additionally require `Origin === request origin`.
- **Uploads:** the browser's `File.type` is ignored for storage. Bytes decide: images, PDF, ZIP (office documents), text and CSV are accepted; anything else is `400`. A file claiming `image/*` whose bytes are not an image is refused. Only images render inline; all other downloads are `attachment`.
- **Malware:** no scanning. Rationale and residual risk recorded in D-009 and the threat model (single-workspace, known users, attachment-only delivery).

## Pass / fail — `node scripts/dev/security-check.mjs`

| # | Check | Result |
| --- | --- | --- |
| 1 | API sends `X-Content-Type-Options: nosniff` | **PASS** |
| 2 | API CSP contains `default-src 'self'` | **PASS** |
| 3 | Framing denied (`X-Frame-Options: DENY` + `frame-ancestors 'none'`) | **PASS** |
| 4 | `Referrer-Policy: no-referrer` | **PASS** |
| 5 | No `Access-Control-Allow-Origin` emitted | **PASS** |
| 6 | HTML page carries the same CSP | **PASS** |
| 7 | HTML page sends Permissions-Policy | **PASS** |
| 8 | Mutation with no Origin → `403 forbidden` | **PASS** |
| 9 | Mutation from a foreign Origin → `403` | **PASS** |
| 10 | Same-origin mutation allowed | **PASS** (201) |
| 11 | Overview endpoint rate limited (≤60 then 429) | **PASS** |
| 12 | 429 uses `rate_limited` | **PASS** |
| 13 | 429 advertises `Retry-After` and `X-RateLimit-Limit` | **PASS** |
| 14 | Fake image (HTML bytes labelled `image/png`) refused | **PASS** (400) |
| 15 | Real PNG uploads | **PASS** (201) |
| 16 | Stored MIME comes from the bytes | **PASS** (`image/png`) |
| 17 | CSV stored with its sniffed type | **PASS** (`text/csv`) |
| 18 | Non-image downloads forced to `attachment` | **PASS** |
| 19 | Downloads keep `nosniff` | **PASS** |
| 20 | Avatar upload rejects non-image bytes | **PASS** (400) |
| 21 | Fixture cleaned up | **PASS** |

Supporting: `node scripts/dev/api-contract.mjs` **17/17**, `node scripts/dev/kanban-concurrency.mjs` **25/25**, `npm run audit` → 100 packages, 0 HIGH/CRITICAL, `tsc --noEmit` 0, `vite build` 0, migrations 1–5 applied locally.

## Bugs found and fixed while doing the step

1. **`/` returned 500.** Setting headers on the asset response threw `TypeError: Can't modify immutable headers` — every HTML request failed. Fixed by merging into a fresh `Headers` and rebuilding the response. Caught by the security check (two header checks failed and `curl /` showed the 500).
2. **Rate limit starvation of legitimate bursts.** With `mutate` at 120/min the concurrency script's cleanup hit 429 and left 20 fixture rows behind. Raised to 300/min (still 5/s, far above human speed) and cleaned the rows.
3. **Declared-image/actual-text mismatch was allowed** once sniffing existed (an HTML file labelled `image/png` was stored as `text/plain`). Now refused outright.

## Not covered / limitations

- **No sign-in rate limiting** — there is no sign-in endpoint yet (Prompt 2).
- **Rate limits are per owner, and every request shares one owner**, so one abusive client consumes everyone's budget. Real per-client limiting needs identity.
- **CI is untested here**: the workflow runs on GitHub, not on this machine. Locally I ran the same commands (`typecheck`, `build`, `audit`); the audit uses OSV because this npm blocks remote package fetches.
- **No SBOM, no image scanning, no WAF rules**; DDoS beyond Cloudflare's defaults is out of scope.
- **Backups are not automated** — the incident-response doc says what to run, but nothing schedules it. Flagged as high residual risk (T13).
- **Not verified in a browser session** beyond `curl`/script checks; the dialogs still can't be driven in this preview environment.

## Next step (awaiting permission)

Prompt 1, Step 8 — observability: structured logs with requestId, error-reporting hooks, and an extended `/api/health`.
