# Production deployment (recorded walk-through)

This is the exact sequence used to put the CRM on Cloudflare Workers, with the
real output. Replace ids only if you are deploying to a different account.

| Thing | Value |
| --- | --- |
| Cloudflare account | `asharkhanggc@gmail.com` (`1a88396fe00705e013f6c95d664b3739`) |
| Worker URL | **https://crm.muhammadashar.workers.dev** |
| D1 database `crm` | `e7bc7508-451c-4215-b4f0-224c5809ecbd` |
| KV `PUBLIC_JWK_CACHE_KV` | `2f79901dc875464ab91ec26f0188281c` |
| R2 `crm-files` | created 2026-12-06T18:11:45Z (`FILES` binding, see step 3) |
| Firebase project | `hackathon-92d97` (existing project; Auth already initialised) |
| Firebase web app | `1:757171088073:web:99a1a4d19c3dc136343b18` |

The Firebase web config (API key, auth domain, project id, app id) is public by
design and committed in `.env.production`; the Worker variable
`FIREBASE_PROJECT_ID` must name the same project. No secret is in the repo.

## 1. Log in

```console
$ npx wrangler login
$ npx firebase login
$ npx wrangler whoami
👋 You are logged in with an OAuth Token, associated with the email asharkhanggc@gmail.com.
```

## 2. Firebase project and web app

A fresh Firebase project has no Authentication configuration until the console
enables it, and the Identity Toolkit admin API answers
`BILLING_NOT_ENABLED` when asked to create it, so this deployment uses the
project already on the account (`hackathon-92d97`), which has Google and
email/password sign-in enabled and the deployed host authorized:

```console
$ npx firebase projects:list
│ Hackathon            │ hackathon-92d97 │ 757171088073   │ [Not specified]      │

$ npx firebase apps:list --project hackathon-92d97
│ Hackathon-final  │ 1:757171088073:web:99a1a4d19c3dc136343b18 │ WEB      │

$ npx firebase apps:sdkconfig WEB 1:757171088073:web:99a1a4d19c3dc136343b18 --project hackathon-92d97
{
  "projectId": "hackathon-92d97",
  "appId": "1:757171088073:web:99a1a4d19c3dc136343b18",
  "storageBucket": "hackathon-92d97.firebasestorage.app",
  "apiKey": "AIzaSyBXigy7Ohv4hUAjDDSFsu5xkb_bRmMUb-M",
  "authDomain": "hackathon-92d97.firebaseapp.com",
  "messagingSenderId": "757171088073",
  "measurementId": "G-WV7BFMRL0C",
  "projectNumber": "757171088073",
  "version": "2"
}
```

The project id and app id were written to `.env.production` (public config) and
to `FIREBASE_PROJECT_ID` in `wrangler.jsonc`.

Authorized domains were extended through the Identity Toolkit admin API with
the Firebase CLI's own credentials (the CLI has no command for it) and then read
back:

```console
PATCH -> 200
authorizedDomains: localhost, hackathon-92d97.firebaseapp.com, hackathon-92d97.web.app, crm.muhammadashar.workers.dev
authorized: true
```

## 3. Cloudflare resources

```console
$ npx wrangler d1 create crm
{
  "d1_databases": [
    { "binding": "crm", "database_name": "crm", "database_id": "e7bc7508-451c-4215-b4f0-224c5809ecbd" }
  ]
}

$ npx wrangler kv namespace create PUBLIC_JWK_CACHE_KV
🌀 Creating namespace with title "PUBLIC_JWK_CACHE_KV"
✨ Success!
{ "binding": "PUBLIC_JWK_CACHE_KV", "id": "2f79901dc875464ab91ec26f0188281c" }
```

Both ids are in `wrangler.jsonc`. Bindings are not secrets. Secrets that are
optional for this deployment (no email provider is configured):

```sh
npx wrangler secret put BREVO_API_KEY       # optional: send email
npx wrangler secret put RESEND_API_KEY      # optional: alternative provider
npx wrangler secret put ERROR_REPORT_WEBHOOK
npx wrangler d1 execute crm --remote --command "SELECT 1"   # smoke-check the binding
```

Per-webhook signing secrets are generated per row when a webhook is created and
stored in D1; there is no global webhook key to set.

R2 was disabled on the account at first (`code: 10042`), so the binding was
added once R2 was enabled in the dashboard:

```console
$ npx wrangler r2 bucket create crm-files
Creating bucket 'crm-files'...

$ npx wrangler r2 bucket list
name:           crm-files
creation_date:  2026-12-06T18:11:45.288Z
```

`wrangler.jsonc` declares it as
`"r2_buckets": [{ "binding": "FILES", "bucket_name": "crm-files" }]`, and
Miniflare simulates the same binding for `npm run dev` and the test suite. The
Worker still treats `FILES` as optional: without the binding every route works,
uploads answer `503 storage_missing` and `/api/health` reports
`storage: missing`.

## 4. Back up, migrate, verify, build, deploy

```console
$ npx wrangler d1 export crm --remote --output="backups/crm-$(date -u +%Y%m%d-%H%M).sql"
🌀 Executing on remote database crm (e7bc7508-451c-4215-b4f0-224c5809ecbd):
├ Creating export
├ Downloading SQL to backups/crm-20261206-1709.sql
🌀 Downloaded to backups/crm-20261206-1709.sql successfully!

$ npm run migrate:remote
▶ 0001_baseline.sql
▶ 0002_query_plan_indexes.sql
▶ 0003_deal_version.sql
▶ 0004_idempotency.sql
▶ 0005_rate_limits.sql
▶ 0006_multiuser_foundation.sql
▶ 0007_workspace_scope.sql
▶ 0008_finish_multiuser.sql
▶ 0009_onboarding.sql
▶ 0010_depth_features.sql
▶ 0011_automation.sql
▶ 0012_differentiators.sql
▶ 0013_usage_limits.sql
▶ 0014_portfolio.sql
Applied 14 migration(s); 14 total (remote).

$ npm run check:schema -- --remote
✔ schema up to date (remote): version 14

$ npm run build
✓ built in 683ms

$ npx wrangler deploy
Uploaded crm (9.63 sec)
Deployed crm triggers (2.78 sec)
  https://crm.muhammadashar.workers.dev
  schedule: */15 * * * *
  schedule: 0 7 * * *
  schedule: 0 3 * * *
Current Version ID: 98c96697-5d7b-451b-9097-d159e0c2f84f
```

The currently serving version is `24abd587-32a4-41f0-b3cf-213904605887`, a
rebuild after the dependency pins in section 7.

`npm run deploy` is not a script: build first, then `wrangler deploy`, because
the Vite plugin redirects `wrangler.jsonc` to the generated
`dist/crm/wrangler.json` and only a fresh build has the assets it points at.

The first deploy on a new account also registers a `workers.dev` subdomain
(`muhammadashar`, after starting on `ashar-crm`); a brand-new subdomain's
certificate takes a couple of minutes to answer TLS, which shows up as
`ERR_SSL_VERSION_OR_CIPHER_MISMATCH` / `SSL alert handshake failure` until it is
ready. The old `ashar-crm` host stops resolving the moment the account subdomain
changes — a `workers.dev` account has exactly one namespace.

## 5. Seed the public demo

`GET /api/demo/me` creates and seeds `ws-demo` on first use, and the 03:00 UTC
cron clears and re-seeds it nightly:

```console
$ curl -s https://crm.muhammadashar.workers.dev/api/demo/me
{"user":{"sub":"demo-user","name":"Demo visitor","email":""},
 "workspace":{"id":"ws-demo","name":"Acme Co (demo)","role":"viewer",
 "seededAt":1796577588175,"timezone":"UTC","rotDays":14,"onboarded":true,"demoMode":true},
 "capabilities":{"database":true,"files":false},"ai":{"available":true}}
```

The two extra populated workspaces (Acme Robotics, Northwind Studio) are seeded
with `node scripts/seed-demo.mjs --remote`.

## 6. Smoke tests (production)

```console
$ curl -s -o /tmp/landing.html -w "status=%{http_code} type=%{content_type}\n" https://crm.muhammadashar.workers.dev/
status=200 type=text/html
<title>Trellis — customer relationships, in one place</title>

$ curl -s -w "\nstatus=%{http_code}\n" https://crm.muhammadashar.workers.dev/api/health
{"ok":true,"status":"ok","appVersion":"0.1.0",
 "instanceId":"crm.muhammadashar.workers.dev","schemaVersion":14,"appliedSchemaVersion":14,
 "checkedAt":"2026-12-06T18:13:21.216Z",
 "checks":{"database":{"status":"ok"},"storage":{"status":"ok"},"assets":{"status":"ok"}}}
status=200

$ curl -s -w "\nstatus=%{http_code}\n" https://crm.muhammadashar.workers.dev/api/me
{"error":"unauthenticated","message":"Sign in to continue."}
status=401

$ curl -s -w "\nstatus=%{http_code}\n" https://crm.muhammadashar.workers.dev/api/public/share/not-a-real-token
{"error":"not_found","message":"This link is no longer available."}
status=404

$ curl -s -w "\nstatus=%{http_code}\n" -X POST https://crm.muhammadashar.workers.dev/api/public/forms/website-enquiries \
    -H 'content-type: application/json' \
    -d '{"name":"Sam Visitor","email":"sam.visitor@example.test","company":"Visitor Co"}'
{"ok":true,"contactId":"d0b4e579-fc20-4260-834a-a491c6a90aa7"}
status=200
```

Before the bucket existed the same response read `"ok":false`,
`"status":"setup_required"` and `storage: missing`; `schemaVersion` and
`appliedSchemaVersion` read `14` either way.

A real signed-in round trip was also exercised against production with a
Firebase ID token (a disposable email/password account created through the
Identity Toolkit API):

```console
GET /api/me            -> 200 workspace ws-5734…6132, role owner
POST /api/contacts     -> 201 90b7d185-b01a-410e-8b7b-d76ecb2fd194
POST /api/lead-forms   -> 201 slug website-enquiries
```

## 7. Continuous integration and deploy

`.github/workflows/ci.yml` runs install → typecheck → tenant-SQL lint → tests →
audit → build on every pull request, and on a push to `main` it then applies
`migrate:remote`, runs `scripts/check-schema.mjs --remote` (which fails the job
if the database is not at `SCHEMA_VERSION`) and deploys with
`cloudflare/wrangler-action`.

Repository secrets required for the deploy job:

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | API token with Workers Scripts + D1 + KV edit on the account |
| `CLOUDFLARE_ACCOUNT_ID` | `1a88396fe00705e013f6c95d664b3739` |

`.github/workflows/backup.yml` exports D1 nightly (`wrangler d1 export … --remote`)
and keeps the SQL as a workflow artifact for 30 days.

Run on PR #1 (`deploy/production-setup`, commit `8a9b083`), run id
[47681505759](https://github.com/MuhammadAsharKhan/CRM/actions/runs/47681505759):
install, typecheck, tenant lint, 242/242 tests, audit (no HIGH/CRITICAL) and
build all green. The deploy job is `main`-only, so the PR itself never deploys;
until the two secrets above exist, a merge to `main` fails at that job by
design rather than deploying with missing credentials.

The audit gate passes because every HIGH advisory on the tree had a published
fix: `react-router` 8.5.3, plus `overrides` for `@grpc/grpc-js` (Firestore),
`undici` and `ws` (Miniflare). Local and CI scans both read `bun.lock`.

## 8. Repeating it from scratch

```sh
npx wrangler login
npx firebase login
npx wrangler d1 create crm
npx wrangler kv namespace create PUBLIC_JWK_CACHE_KV
# paste the ids into wrangler.jsonc, set FIREBASE_PROJECT_ID
npm run migrate:remote
npm run check:schema -- --remote
npm run build
npx wrangler deploy
node scripts/seed-demo.mjs --remote   # optional populated workspaces
```
