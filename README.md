# Trellis

Trellis is a single-workspace CRM: overview dashboard, contacts, companies, a
drag-and-drop deal board, tasks, notes and file attachments. One Cloudflare
Worker serves the React app and a Hono JSON API, with D1 for data and R2 for
files.

## Run it

```sh
bun install        # or: npm install --no-package-lock
cp .env.example .env  # then fill in the Firebase web app config
npm run migrate    # create/upgrade the local D1 schema
node scripts/seed-demo.mjs  # optional: two populated demo workspaces
npm run dev        # http://localhost:5173 with local D1 and R2 (Miniflare)
npm run build      # dist/client (assets) + dist/crm/index.js (Worker)
npm run typecheck  # tsc --noEmit
npm test           # tenant-SQL lint → migrations → dev server → node --test
```

`npm test` starts its own Worker on `127.0.0.1:5299` and needs no Firebase
account: the suite mints unsigned emulator tokens and points the Worker at an
emulator host through a temporary `.dev.vars` (a developer's own copy is backed
up and restored).

Signing in needs a Firebase project: create a web app, enable Google and
email/password under Authentication → Sign-in method, and put its config in
`.env` (see `.env.example`). The Worker must be pointed at the same project
(`FIREBASE_PROJECT_ID` in `wrangler.jsonc`, or `.dev.vars` for local work).
`/demo` needs none of this — it is public and read-only.

The schema comes from `migrations/*.sql`; the Worker never creates tables. If the
database is behind the code, the app answers `503 migration_required` and tells
you to run `npm run migrate`.

Each signed-in person gets their own workspace (owner role) on first sign-in,
seeded with sample data; Settings can rename it, restore the sample data or clear
it. Inviting a teammate adds them with the role you choose (admin, member or
viewer), and the Worker enforces that role on every route.

## Free plan

There is no paid tier. Every workspace is capped so it fits inside the
Cloudflare and Firebase free allowances, and the caps are enforced by the Worker
(client checks are only cosmetic):

| Limit | Free plan |
| --- | --- |
| Records (contacts + companies + deals) | 10,000 per workspace |
| Members | 5 per workspace (owner included) |
| File storage | 500 MB per workspace, 10 MB per file |
| AI drafts | 50 per workspace per day |
| Emails sent | 100 per workspace per day (mailto drafts are unlimited) |
| CSV import | 2,000 rows per import |
| Webhooks | 5 per workspace |
| R2 storage, whole deployment | 9 GB of the 10 GB free allowance |
| R2 Class A operations (put, delete) | 800,000 a month of 1,000,000 free |
| R2 Class B operations (read) | 8,000,000 a month of 10,000,000 free |

A capped request answers `402 plan_limit` (capacity) or `429 plan_limit` (daily
or monthly allowance) with `{ error, message, metric, limit, used, resetsAt }`,
and the UI explains it as "Free plan limit reached — remove unused records or
wait until reset." Daily meters reset at 00:00 UTC and the R2 ones on the 1st;
`GET /api/usage` and Settings → Usage show them.

The R2 caps are deliberately account-wide and sit under the free numbers, because
R2 bills per operation and per stored byte once those are passed: an upload or
download that would cross them is refused with `429` and nothing is written. The
counters live in `r2_ops`, one row per workspace and month.

Counters are kept for seven days (R2 months for two); the nightly cron deletes
older rows in bounded batches.

The deployment also watches its own platform budget. Once a day's traffic passes
90k requests, 90k D1 writes or the AI-Call estimate for 9.5k Neurons, expensive
work (AI drafts, imports, email sending) answers `503 service_busy` with a
`Retry-After` until the reset, while normal reads and writes keep working.

## Configuration

Nothing secret is committed. Two kinds of value are involved.

**Public build-time variables** (`VITE_*`, compiled into the browser bundle).
These identify the Firebase project; they do not authorise anything, and every
visitor receives them, so they are safe to commit and to print. Put them in
`.env` for local work and `.env.production` for `npm run build`:

| Variable | Where to find it |
| --- | --- |
| `VITE_FIREBASE_API_KEY` | Firebase console → Project settings → Your apps → Web app config |
| `VITE_FIREBASE_AUTH_DOMAIN` | same (`<project>.firebaseapp.com`) |
| `VITE_FIREBASE_PROJECT_ID` | same — must equal the Worker's `FIREBASE_PROJECT_ID` |
| `VITE_FIREBASE_APP_ID` | same (`1:…:web:…`) |
| `VITE_FIREBASE_AUTH_EMULATOR_HOST` | local only (`127.0.0.1:9099`), never set in production |

**Worker variables** (plain, in `wrangler.jsonc` `[vars]`): `FIREBASE_PROJECT_ID`
(the audience every ID token is verified against) and `EMAIL_FROM` (the verified
sender address for Brevo/Resend).

**Secrets** live only in the deployment (`wrangler secret put <NAME>`):

| Name | Required for |
| --- | --- |
| `BREVO_API_KEY` | Sending email through Brevo (free tier) |
| `RESEND_API_KEY` | Sending email through Resend (alternative to Brevo) |
| `ERROR_REPORT_WEBHOOK` | Forwarding error reports to an external sink |
| `INSTANCE_ID` | A fixed deployment name in logs and `/api/health` |

Without either email key, mail is drafted and never sent (the UI says so).
Bindings are not secrets and are declared in `wrangler.jsonc`: `DB` (D1),
`FILES` (R2), `PUBLIC_JWK_CACHE_KV` (KV, caches Google's signing keys) and `AI`
(Workers AI). Per-webhook signing secrets are **generated per row** when the
webhook is created, stored in D1 and shown once; there is no global webhook
key to set, and none is needed because each endpoint gets its own HMAC secret.

## Firebase setup

```sh
npx firebase login
npx firebase projects:list                      # or: npx firebase projects:create crm-<suffix>
npx firebase apps:create WEB "CRM web" --project <project-id>
npx firebase apps:sdkconfig WEB <appId> --project <project-id>   # the VITE_* values
```

Then, in the console for that project:

1. **Authentication → Sign-in method → Google → Enable.** Enable
   Email/Password too if you want the email form; the UI offers both.
2. **Authentication → Settings → Authorized domains → Add domain** and add the
   deployed host, e.g. `crm.<subdomain>.workers.dev`. `localhost` is already
   there; a custom domain must be added the same way. Without this the popup
   fails with `auth/unauthorized-domain`.
3. Copy the web app config into `.env` (local) and `.env.production` (build).
   These are the `VITE_*` values above — public by design.
4. Set the Worker's `FIREBASE_PROJECT_ID` in `wrangler.jsonc` to the same project.
None of this needs a paid plan: Firebase Auth's Spark tier covers 50,000 MAU.

## Cloudflare setup

```sh
npx wrangler login
npx wrangler d1 create crm
npx wrangler r2 bucket create crm-files
npx wrangler kv namespace create PUBLIC_JWK_CACHE_KV
```

Paste the three printed ids into `wrangler.jsonc` (`d1_databases[0].database_id`,
`kv_namespaces[0].id`; R2 is addressed by bucket name). The database id is not a
secret — it is an account-local identifier — but the account API token is.

## Migrate and deploy

The order matters: back up, migrate, verify the schema, build, deploy, seed,
smoke test. Deploying before migrating makes every request answer
`503 migration_required`.

```sh
# 1. Back up the remote database first (plain SQL, restorable with --file)
npx wrangler d1 export crm --remote --output="backups/crm-$(date -u +%Y%m%d-%H%M).sql"

# 2. Apply migrations 0001 → latest
npm run migrate:remote

# 3. Guard: the code's SCHEMA_VERSION must equal the applied version
npm run check:schema -- --remote

# 4. Build with the production Firebase config, then deploy
npm run build
npx wrangler deploy
```

CI runs the same sequence on every push to `main`
(`.github/workflows/ci.yml`) and refuses to deploy if step 3 disagrees. It needs
the repository secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
`.github/workflows/backup.yml` exports the database nightly and keeps the SQL as
an artifact for 30 days.

The recorded production run — real ids, commands and output, including the
Cloudflare and Firebase setup — is in [`docs/deploy.md`](docs/deploy.md).

`wrangler.jsonc` routes `/api/*` to the Worker and everything else to the SPA
assets. `deploy.json` is an optional prebuilt upload manifest
(`dist/crm/index.js` + `dist/client`) if you would rather ship build output.

## Database migrations

Migrations are append-only: never edit one that has been applied anywhere.

1. Add `migrations/0015_what_it_does.sql` (next number, four digits).
2. Bump `SCHEMA_VERSION` in `src/worker/db.ts` to that number.
3. `npm run migrate` locally, then `npm run check:schema`.
4. `npm test` — it runs the tenant-SQL lint, applies migrations and the suite.
5. `npm run migrate:remote`, `npm run check:schema -- --remote`, deploy.

## Demo data

- **Public read-only demo:** `GET /api/demo/me` creates `ws-demo` and seeds it on
  first use; the 03:00 UTC cron clears and re-seeds it nightly. To seed it on a
  fresh deployment, request `curl -s https://<worker>/api/demo/me`.
- **Two fully populated workspaces** (Acme Robotics, Northwind Studio) for
  screenshots: `node scripts/seed-demo.mjs` locally or
  `node scripts/seed-demo.mjs --remote` against the deployed database. The script
  is idempotent; sign-in for those owners still goes through Firebase.

## Troubleshooting

| Symptom | Cause and fix |
| --- | --- |
| `503 migration_required` | Code is ahead of the database. `npm run migrate:remote`, then `npm run check:schema -- --remote`, then redeploy. |
| `503 database_missing` | No D1 binding. Create the database, paste its id into `wrangler.jsonc`, deploy again. |
| `503 ai_unavailable` | The `AI` binding is missing or the model failed. Drafting is optional; everything else works. Redeploy with the `ai` block in `wrangler.jsonc`. |
| `503 auth_not_configured` | `FIREBASE_PROJECT_ID` is unset or the `PUBLIC_JWK_CACHE_KV` binding is missing, so Google's keys cannot be cached. |
| `401 unauthenticated` for a signed-in user | The browser is signed into a different Firebase project than the Worker verifies. `VITE_FIREBASE_PROJECT_ID` must equal `FIREBASE_PROJECT_ID`. |
| `auth/unauthorized-domain` in the popup | Add the deployed host under Authentication → Settings → Authorized domains. |
| "Sign-in is not available right now" | The Firebase project behind the build is unusable: the API key was revoked, the project is scheduled for deletion (`gcloud projects describe <id>` shows `DELETE_REQUESTED`), or Auth was never initialised. The page never prints the SDK's own error text; the browser console logs the code. |
| "Could not reach the server" | `fetch` rejected before a response — offline, or the Worker is unreachable. Nothing was written. |
| `503 service_busy` | The deployment reached 90% of a daily platform budget. Expensive work pauses until 00:00 UTC; reads and writes continue. |
| `402`/`429 plan_limit` | The workspace hit a free-plan cap; the response names the metric, limit and reset time. |
| `403 read_only_demo` | A write was attempted against `/api/demo/*`, which is read-only by design. |

## Where things are

- `src/worker/` is the Hono API. `db.ts` owns the schema check, `seed.ts` the
  sample data, `firebase.ts` token verification, `auth.ts` the middleware chain,
  `tenancy.ts` workspace resolution and provisioning, `routes/*` the endpoints
  (`routes/demo.ts` is the public read-only demo, `routes/forms.ts` the public
  lead forms). `custom-fields.ts` and `pipelines.ts` hold the helpers shared by
  the contact/company/deal routes.
- `src/app/` is the React app. `components/ui.tsx` holds the primitives
  (buttons, inputs, dialogs, drawer, menus, toasts); `pages/*` the screens;
  `lib/api.ts` the data hooks (TanStack Query) and the authorised fetch;
  `lib/firebase.ts` + `lib/auth.tsx` the Firebase session.
- `src/shared/types.ts` is the contract between the two.
- `src/styles.css` holds the design tokens. Everything rounded is a squircle
  via `corner-shape`; true circles use the `round` class.

## Security notes

Every `/api/*` route requires a verified Firebase ID token (`Authorization:
Bearer <id token>`) and scopes queries by the `workspace_id` resolved from that
user's membership. Mutations must also be same-origin. Files are addressed by
database row, never by R2 key, so a leaked key is not enough to read an object.
Personalised responses are `Cache-Control: private, no-store`.

`scripts/check-tenant-sql.mjs` (run first by `npm test`) fails the build when a
statement touching a workspace-owned table does not filter `workspace_id`, unless
the line above it carries a `// tenant-global:` note explaining which unguessable
secret reaches the row instead. `tests/isolation.test.mjs` creates every entity in
one workspace and proves another workspace gets `404` for GET, PATCH and DELETE.

Access is granted either by owning a workspace (provisioned on first sign-in,
then named during onboarding) or by accepting an invitation from an
owner/admin. `/api/demo/*` is the one public read surface: a seeded workspace
mounted on the same routers with every write refused (`403 read_only_demo`).

Firebase needs its domain allow-listed (Authentication → Settings → Authorized
domains), and the CSP allows `identitytoolkit` / `securetoken` plus
`accounts.google.com` for the popup. `Cross-Origin-Opener-Policy` is
`same-origin-allow-popups` for the same reason: `same-origin` breaks
`signInWithPopup`.
