# Threat model

Date: 2026-11-14 · Scope: this Worker + D1 + R2 deployment as it stands after Master Prompt 1, Step 7.

## What the system is

A single-workspace CRM: no accounts, one fixed owner (`local-user`) on the Worker side, one D1 database, one R2 bucket. The browser talks to the Worker on the same origin; there is no third-party embed, no user-supplied HTML rendering and no server-side rendering of customer content.

**That shape drives every decision below.** Several classic risks (tenant isolation, privilege escalation between users, session fixation) do not exist yet — and will appear the moment Prompt 2 adds real accounts. The risks that *do* exist are listed with their current mitigation.

| # | Threat | Vector | Mitigation in place | Residual risk |
| --- | --- | --- | --- | --- |
| T1 | **Anyone with the URL can read/write the workspace** | The deployment has no authentication by design | Documented in `docs/auth-reality.md`; deployment is expected to be private (unlisted URL, access in front of it) | **High if published publicly.** Prompt 2 (accounts) is the real fix. |
| T2 | **CSRF** | A malicious page makes the browser POST to this origin | Mutations require `Origin` to equal the request origin (`requireUser`); no cookies are used, so a cross-site request cannot carry credentials, and `SameSite` is moot | Low |
| T3 | **XSS via stored data** | A contact name or note contains `<script>` | React escapes all interpolated values; no `dangerouslySetInnerHTML`; CSP `script-src 'self'` (no `unsafe-inline` in production); `object-src 'none'` | Low |
| T4 | **XSS via uploaded files** | Upload HTML/SVG and get it served from this origin | Uploads are sniffed by magic bytes; HTML/JS is refused; only raster images may render inline; everything else is `Content-Disposition: attachment`; `nosniff` on every response | Low |
| T5 | **Stored malware** | A user attaches an infected PDF/zip | No scanning. Type sniffing, size cap (10 MB), attachment disposition | **Accepted** — see D-009. Single-workspace, known users. |
| T6 | **Resource exhaustion / abuse** | Scripted requests to expensive endpoints | D1 fixed-window rate limits: mutate 300/min, search 120/min, overview 60/min, upload 30/min; every list is paginated and bounded | Medium: limits are per owner, and the owner is shared, so one abuser affects everyone using this instance |
| T7 | **SQL injection** | Crafted ids or search terms | Every query is parameterised; search terms strip `%`/`_` before `LIKE` | Low |
| T8 | **Mass assignment** | POST `{ owner_sub, role, ... }` | Shared parsers read whitelisted keys only (Step 6) | Low |
| T9 | **Broken access control on files** | Guess another file's id | File rows are looked up by `owner_sub`; keys are server-generated (`<owner>/<uuid>`); R2 is private (no public bucket URL) | Low |
| T10 | **Duplicate writes on retry** | Client retries a create | `Idempotency-Key` claim-then-execute (Step 6) | Low |
| T11 | **Supply chain** | A dependency gains a malicious or vulnerable release | `npm run audit` (OSV) fails CI on high/critical; lockfile committed | Medium: no SBOM, no provenance checks |
| T12 | **Secrets in the client** | Keys baked into the bundle | There are no server secrets yet; no API keys in the app; `.env`/`.dev.vars` are gitignored | Low today, revisit when integrations arrive |
| T13 | **Data loss** | Bad migration or accidental delete | Migrations are versioned and additive; `DELETE /workspace/data` is explicit; D1 backups are the operator's responsibility | **High** — no automated backup is configured (see incident response) |
| T14 | **Information leak in errors** | SQL text or stack traces in a 500 | `onError` logs server-side and returns `{ error: 'internal_error', message: 'Something went wrong.' }`; `fail()` never includes internals | Low |
| T15 | **Clickjacking** | Framing the app | `X-Frame-Options: DENY` + `frame-ancestors 'none'` | Low |

## Explicitly out of scope (until later prompts)

- Multi-user accounts, roles, per-tenant isolation (Prompt 2).
- Email, webhooks, imports, billing — none exist yet.
- Malware scanning infrastructure.
- DDoS beyond Cloudflare's edge defaults.
- Backup/restore automation.

## Standing assumptions

1. The deployment is not advertised publicly until Prompt 2 lands.
2. Only trusted people operate the instance.
3. Cloudflare terminates TLS; `Strict-Transport-Security` is sent on HTTPS only.
4. The operator keeps `npm run audit` green before each deploy.
