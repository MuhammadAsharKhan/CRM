# CRM

A single-workspace CRM: overview dashboard, contacts, companies, a drag-and-drop
deal board, tasks, notes and file attachments. One Cloudflare Worker serves the
React app and a Hono JSON API, with D1 for data and R2 for files.

## Run it

```sh
bun install        # or: npm install --no-package-lock
cp .env.example .env  # then fill in the Firebase web app config
npm run migrate    # create/upgrade the local D1 schema
node scripts/seed-demo.mjs  # optional: two populated demo workspaces
bun run dev        # http://localhost:5173 with local D1 and R2 (Miniflare)
bun run build      # dist/client (assets) + dist/crm/index.js (Worker)
bun run typecheck  # tsc --noEmit
```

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

A capped request answers `402 plan_limit` (capacity) or `429 plan_limit` (daily
allowance) with `{ error, message, metric, limit, used, resetsAt }`, and the UI
explains it as "Free plan limit reached — remove unused records or wait until
reset." Daily meters reset at 00:00 UTC; `GET /api/usage` and Settings → Usage
show them.

Counters are kept for seven days; the nightly cron deletes older rows in bounded batches.

The deployment also watches its own platform budget. Once a day's traffic passes
90k requests, 90k D1 writes or the AI-Call estimate for 9.5k Neurons, expensive
work (AI drafts, imports, email sending) answers `503 service_busy` with a
`Retry-After` until the reset, while normal reads and writes keep working.

## Secrets

Nothing secret is committed. The Firebase web config in `.env` is public by
design (it identifies the project, it does not authorise anything); the values
below are the ones that are secret and live only in the deployment:

| Name | Required for | Where it goes |
| --- | --- | --- |
| `BREVO_API_KEY` | Sending email through Brevo (free tier) | `wrangler secret put BREVO_API_KEY` |
| `RESEND_API_KEY` | Sending email through Resend (alternative to Brevo) | `wrangler secret put RESEND_API_KEY` |
| `ERROR_REPORT_WEBHOOK` | Forwarding error reports to an external sink | `wrangler secret put ERROR_REPORT_WEBHOOK` |
| `INSTANCE_ID` | Optional fixed name for this deployment in logs and `/api/health` | `wrangler secret put INSTANCE_ID` |

Without either email key, mail is drafted and never sent (the UI says so).
Bindings are not secrets and are declared in `wrangler.jsonc`: `DB` (D1),
`FILES` (R2), `FIREBASE_PUBLIC_JWK_CACHE_KV` (KV) and `AI` (Workers AI).
`FIREBASE_PROJECT_ID` and `EMAIL_FROM` are plain variables, not secrets.
Per-webhook signing secrets are generated per row and live in D1; only their
value at creation time is shown once.

## Deploy

```sh
wrangler d1 create crm                 # paste the id into wrangler.jsonc
wrangler r2 bucket create crm-files
npm run migrate:remote                 # apply migrations to the deployed DB
npx wrangler deploy
```

`wrangler.jsonc` already routes `/api/*` to the Worker and everything else to the
SPA assets. `deploy.json` is an optional prebuilt upload manifest
(`dist/crm/index.js` + `dist/client`) if you would rather ship build output.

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
