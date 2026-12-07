# Threat model

Date: 2026-12-07 · Shape: multi-tenant CRM (one Worker, one D1 database, one R2
bucket) with Firebase Authentication as the identity provider.

## What the system is

One Cloudflare Worker serves the React app and a Hono JSON API. Data lives in a
single D1 database where every tenant-owned row carries `workspace_id`; files
live in one private R2 bucket addressed only through `files` rows. Identity is a
Firebase ID token minted by Google or by email/password in the Firebase project;
the Worker verifies `iss`, `aud`, `exp` and `auth_time` against that project and
caches Google's signing keys in KV. The workspace is resolved from the
authenticated user's active `memberships` row — never from a header, query
string or request body.

Four roles exist per workspace: `owner`, `admin`, `member`, `viewer`. The
`owner` alone holds `destructive` (reset, clear, delete workspace); `admin` adds
settings, members, audit and export; `member` may create and may change or delete
only records they created or are assigned; `viewer` reads.

There is also a platform control plane (`/api/platform`, `/platform`) for
aggregate operations. It is bootstrapped only from `SUPERADMIN_EMAILS`, never
returns customer record contents, and every mutation is audited. Non-admins see
`404`, not `403`.

Public surfaces are deliberate and narrow: `/api/demo/*` (read-only seeded
workspace), `/api/public/forms/:slug` + `/f/:slug` (lead capture), `/s/:token`
(redacted share page), `/api/invitations/:token` (preview) and
`/api/invitations/:token/accept`, plus `/api/health`.

| # | Threat | Vector | Mitigation in place | Residual risk |
| --- | --- | --- | --- | --- |
| T1 | **Cross-tenant read/write** | Guess or replay another workspace's record id | Workspace comes from the session (`memberships`), never the client. Every tenant statement filters `workspace_id`, enforced by `scripts/check-tenant-sql.mjs` before any test runs; `tests/isolation.test.mjs` proves GET/PATCH/DELETE of foreign ids answer `404`. | Low. Any new table must be added to the lint's `TENANT_TABLES`; a miss is caught by review, not by SQL. |
| T2 | **CSRF** | A malicious page makes the browser POST here | No cookies and no ambient credentials: every request carries an explicit `Authorization: Bearer <id token>`, which a cross-site page cannot add. Mutations additionally require `Origin` to equal the request origin. | Low. |
| T3 | **XSS via stored data** | A contact name, note or custom value contains `<script>` | React escapes interpolated values; no `dangerouslySetInnerHTML`; CSP `script-src 'self'` (no `unsafe-inline` in production). Public form/share pages escape every interpolated value with a local `escapeHtml`. | Low. |
| T4 | **XSS via uploaded files** | Upload an HTML/SVG file and get it served from this origin | Bytes are sniffed; the sniffed type is what is stored and served. HTML/JS is refused; only raster images may render inline, everything else is `Content-Disposition: attachment`; `nosniff` on every response. R2 is private and objects are addressed by row id, never by key. | Low. |
| T5 | **Stored malware** | A user attaches an infected PDF/zip | No scanning. Magic-byte typing, 10 MB per file, attachment disposition, private bucket. | **Accepted** for a known team; revisit before files are shareable outside the workspace. |
| T6 | **Resource exhaustion / cost** | Scripted requests to expensive endpoints | Fixed-window D1 rate limits per workspace+user (`mutate`, `search`, `overview`, `upload`), unauthenticated buckets for failed sign-ins and public forms counted in isolate memory first (D-019). Free-plan caps answer `402`/`429` and refuse the write; R2 operations are capped per month account-wide; the platform kill switch pauses expensive work at 90% of a daily budget. | Medium: a distributed flood is throttled per isolate, not globally. |
| T7 | **SQL injection** | Crafted ids, search terms or filter values | Every query is parameterised; `LIKE` terms strip `%`/`_`; custom-field filters are built from server-known keys with bound values. | Low. |
| T8 | **Mass assignment / privilege escalation** | POST `role`, `created_by`, `workspace_id` | Hand-written parsers read whitelisted keys only; `created_by`/`updated_by`/`actor_id` come from the session; role changes go through `PATCH /members/:id` behind `manage_members`, cannot mint an owner except from an owner, and never remove the last owner. | Low. |
| T9 | **Broken access control on files** | Guess another file's id | File rows are read with `workspace_id`; keys are server-generated (`<workspace>/<uuid>`); the bucket is private; downloads count against the R2 read meter. | Low. |
| T10 | **Duplicate writes on retry** | Client retries a create | `Idempotency-Key` is claimed before the handler runs; a replay gets `409 idempotency_conflict` or the stored response. | Low. |
| T11 | **Supply chain** | A dependency gains a vulnerable release | `npm run audit` scans the committed `bun.lock` against OSV in CI and fails on HIGH/CRITICAL. As of 2026-12-07: no HIGH/CRITICAL; five advisories on `hono@4.13.13` (1 LOW, 4 MODERATE — `css()` escaping, `csrf()` ping requests, `validator('form')` with multipart extras, `mount()` prefix bypass, RegExpRouter wildcard middleware), all fixed in `4.13.16`. The project uses none of `css()`, `csrf()`, `validator('form')` or `mount()`, and routes are registered with `app.route`/`app.use` rather than `app.mount`. Upgrade to `hono@4.13.16` is the tracked fix. | Low–Medium: an unreviewed high advisory fails CI, but nothing proves provenance or an SBOM yet. |
| T12 | **Secrets in the client** | Keys baked into the bundle | The only build-time values are Firebase web identifiers (`VITE_*`), which are public by design. Server secrets (`BREVO_API_KEY`, `RESEND_API_KEY`, `ERROR_REPORT_WEBHOOK`, `INSTANCE_ID`) live only in the deployment via `wrangler secret put`; `.env`, `.env.local` and `.dev.vars` are gitignored, and `.env.production` holds only the public app config. Per-webhook HMAC secrets are generated per row, stored in D1 and shown once. Share-link and invitation tokens are stored as SHA-256 hashes. | Low. |
| T13 | **Data loss** | Bad migration, accidental delete, provider failure | Migrations are append-only and versioned, with a pre-migration export script; `SCHEMA_VERSION` disagrees → `503 migration_required` instead of half-working. Soft delete plus a 30-day trash for tenant records. `DELETE /api/workspace` is owner-only, deletes child rows before the workspace row, and removes R2 objects by the keys its `files` rows held. Nightly `wrangler d1 export` runs in `.github/workflows/backup.yml` (30-day artifact). | Medium: restore is operator-run and exercised by `docs/runbook.md`, not automated. |
| T14 | **Information leak in errors/logs** | SQL text, stack traces, tokens or emails in a 500 or a log line | `onError` returns `{ error: 'internal_error', message: 'Something went wrong.' }`; `fail()` never includes internals; every log line passes `redact` (emails, bearer tokens, credential-named fields, long blobs). Every response carries `X-Request-Id`. | Low. |
| T15 | **Clickjacking** | Framing the app | `X-Frame-Options: DENY` and `frame-ancestors 'none'` on the app; the public lead form (`/f/:slug`) and share page (`/s/:token`) are deliberately embeddable and carry `x-robots-tag: noindex`. | Low. |

## Multi-tenant specific threats

| # | Threat | Mitigation |
| --- | --- | --- |
| M1 | **Invitation theft** | The raw token is returned once to the inviter and stored only as a SHA-256 hash; acceptance requires the signed-in email to match; single use is enforced by the pending → accepted claim; a week's TTL. |
| M2 | **Share-link leakage** | 256-bit random token, hashed at rest, TTL chosen per link, revocation keeps the row but stops resolving; the payload is redacted (no emails, phones, or internal notes) and the HTML page is `noindex`. |
| M3 | **Removed teammate keeps access** | Membership goes `deactivated`; the next request no longer resolves that workspace. The account keeps its own personal workspace, which is intended; `access_revoked` answers an account whose only membership was revoked. |
| M4 | **Platform operator overreach** | `/api/platform` is guarded by `SUPERADMIN_EMAILS` bootstrap plus `platform_admins`; the control-plane lint fails the build if a statement returns a customer content column; every mutation is audited with the actor's email; suspension is reversible and does not delete data. |
| M5 | **Public lead-form abuse** | Per-IP fixed window (20/min), honeypot field, per-workspace record cap, no authentication required by design and no data returned beyond the created contact id. |
| M6 | **Demo workspace confusion** | `/api/demo/*` is a separate mount with every write refused (`403 read_only_demo`) and is re-seeded nightly; it is never the caller's own workspace. |
| M7 | **Token replay after revocation** | Firebase tokens are short-lived (1 h) and verified on every request; membership, role and workspace status are read from D1 each time, so a revoked role applies on the next request rather than when the token expires. |
| M8 | **Free-plan budget as a denial-of-service vector** | Per-workspace caps and the platform kill switch stop one tenant from consuming the deployment's daily allowance; expensive paths (`AI`, import, email) answer `503 service_busy` first. |

## Explicitly out of scope

- Malware scanning infrastructure.
- DDoS beyond Cloudflare's edge defaults.
- MFA enforcement (available in Firebase, not enforced by the app).
- Customer-managed encryption keys and field-level encryption.
- Multi-region or cross-provider failover.

## Standing assumptions

1. Cloudflare terminates TLS; HSTS is sent on HTTPS only.
2. Firebase enforces the sign-in methods and authorized domains; the app trusts
   the verified token, not the browser's report of who is signed in.
3. The operator keeps `npm run audit` green and reviews the MODERATE advisory
   list before each deploy.
4. Only trusted people operate the deployment until customer self-service and
   billing exist.
