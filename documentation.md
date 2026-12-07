# CRM — Project Documentation

A single-workspace CRM that runs as one Cloudflare Worker: a React SPA served as static assets plus a Hono JSON API on the same origin, backed by Cloudflare D1 (SQL) and R2 (object storage). There are no accounts; the Worker attaches one fixed workspace owner to each request.

---

## 1. Features

| Area | What it does |
| --- | --- |
| **Overview** | KPI tiles (pipeline value, won this month vs last, open deals, new contacts in 30 days, tasks due in 24h), a 6-month won-revenue bar series, per-stage totals, recent activity feed and upcoming tasks. |
| **Contacts** | Paginated list (25/page) with text search, status filter, company filter and sort by activity or name. Detail page: profile, inline editing, activity log, related deals, attachments, avatar upload. |
| **Companies** | List with search and per-company rollups (contact count, open deals, open value). Detail page: company profile, people, deals, activity. |
| **Deals** | Kanban board (drag and drop between six stages, ordered by `position`) and list view. Detail drawer with editing, stage history, notes and files. |
| **Tasks** | Open/done list ordered by due date, quick complete toggles, optional link to a contact or deal. |
| **Notes / activity** | Typed entries (`note`, `call`, `email`, `meeting`) on contacts and deals; stage changes, record creation and file uploads are logged automatically. |
| **Files** | Upload up to 10 MB, attach to a contact/deal/company, stream back inline or as a download. Avatars are separate, PNG/JPEG/WebP/GIF up to 4 MB. |
| **Search** | `Ctrl/⌘ + K` command palette across contacts, companies and deals. |
| **Custom fields** | Owner/admin defines fields per record type (text, number, date, select, multiselect, boolean, required or not); forms render them, detail pages show them, lists filter on them with `cf.<key>=value`. Values live in each record's `custom_data` JSON and are validated against the definitions. |
| **Pipelines** | Any number of pipelines, each with ordered stages that carry a probability and colour. Deals belong to one pipeline and keep their stage key; the board, list and forecast are per pipeline, and the weighted value is `value × stage probability`. |
| **Web-to-lead forms** | A public form per lead (name, slug, fields, redirect, honeypot), embedded on any site with an iframe snippet. `GET /f/:slug` renders it (framing allowed); `POST /api/public/forms/:slug` is unauthenticated, IP rate-limited and honeypot-guarded, and creates a contact plus an optional deal while logging a submission. Submissions are listed in Settings. |
| **CSV import / export** | Import contacts, companies or deals from a CSV up to 2 MB: preview the first ten mapped rows, fix the column mapping, then commit in 50-row batches with a created/skipped/error report. Export any entity to a UTF-8 CSV of the workspace's rows. |
| **Duplicates + merge** | A scan clusters contacts by exact email, normalised phone and name similarity ≥ 0.85 (bounded Levenshtein over 500 rows), and companies by domain and name. A side-by-side dialog merges secondaries into the primary: children (deals, activities, tasks, files, contacts) move over, blank fields are filled, and the secondaries are deleted. |
| **Email templates** | Templates with `{{first_name}}`, `{{last_name}}`, `{{company}}`, `{{deal_title}}`, `{{deal_value}}`, `{{owner_name}}` and `{{my_name}}` merge tags, rendered server-side and HTML-escaped. Preview against a contact/deal, then send through Brevo or Resend when a key is configured — otherwise the browser opens a `mailto:` draft. A send never blocks the UI. |
| **Cadences** | Ordered steps (delay in days, then send a template or create a task) that enroll contacts, optionally attached to a deal. A 15-minute cron executes due steps in batches and advances or completes them; a reply from the contact or a closed deal stops the enrollment automatically. Enroll from a contact or the deal drawer. |
| **Deal health** | Each deal carries a next step and its due time. A daily cron flags deals whose next step is due and that have no activity for the workspace's `rot_days` (default 14), notifies the assignee, and clears the flag on the next activity. The board card shows a red dot, the list a "Rotting" filter. |
| **Notifications** | An activity mentioning `@[Name](userId)` notifies each mentioned active member. The shell polls `/api/notifications` every 30 seconds, shows an unread badge and a dropdown, and marks items read. The cron jobs use the same inbox for rotting deals. |
| **Forecast & goals** | `GET /api/forecast?period=month\|quarter` returns weighted value (value × stage probability), best case and committed, split by pipeline and by owner. Goals hold a target per period, metric (`revenue`, `deals_won`) and optionally a person; their actual is computed from won deals. The overview shows the forecast widget and a goal gauge with progress bars. |
| **Audit log** | Every successful create, update and delete writes one `audit_events` row (actor, action, target, metadata) from a single middleware, so no route can forget it. Owners and admins read it at `GET /api/audit` with actor/action filters and paging; Settings renders the table. |
| **Share links** | A deal or company can be shared as a read-only public link (random token, only its SHA-256 hash stored, 1–365 day expiry, revocable). `GET /api/public/share/:token` returns a redacted payload and `GET /s/:token` renders a standalone page — never an email, phone or activity note. |
| **Webhooks** | Owner/admin can register https endpoints for deal/contact/company events. Deliveries queue in `webhook_deliveries`, POST JSON with `X-CRM-Signature: sha256=<hmac>` and are retried three times with backoff by the 15-minute cron. The URL guard rejects non-https, credentials in the URL and private/loopback/metadata addresses. |
| **Free-plan limits** | No paid tier: every workspace is capped inside the Cloudflare free allowances — 10,000 records, 5 members, 500 MB files, 50 AI drafts/day, 100 emails/day, 2,000 rows per import, 5 webhooks. A capped request answers `402`/`429 plan_limit` with `{ limit, used, resetsAt }`; a deployment near its platform budget pauses AI, imports and email with `503 service_busy` and `Retry-After` while reads stay up. A failed operation never spends a unit: a refused or unsent email and a failed AI draft are refunded to the day they were claimed, and an upload whose record write fails removes the object it stored. `GET /api/usage` feeds Settings → Usage and the onboarding note. |
| **AI drafting (optional)** | With the Workers AI binding (`@cf/google/gemma-4-26b-a4b-it`), `POST /api/ai/draft` drafts a follow-up, an account summary or a next step from the record's public fields and its last five activities. A hard per-workspace cap (50 calls/day) is enforced through `ai_usage` (429 when spent), and a failed model call refunds the call it claimed. Without the binding the API answers `503 ai_unavailable` and `/me` reports `ai.available: false`, so the buttons disappear. Drafts are editable. |
| **Settings** | Rename workspace, see free-plan usage meters, manage custom fields, pipelines, email templates, cadences, rotting threshold, goals, share links, webhooks, the audit log, lead forms, connection status for database/storage, restore sample data, or delete all workspace data. |
| **Accounts** | Firebase sign-in with Google or email/password, an invitation flow (`/invite/:token`), and a three-step onboarding that names the workspace, picks its timezone, chooses sample data and invites teammates. |
| **Getting started** | A dismissible card on the Overview for a new workspace: add a company, a contact, a deal, invite a teammate, connect email, publish a form. Each step is derived from real data (`GET /api/checklist`), links to the action, and the dismissal is stored on the workspace so the card never returns. |
| **Marketing + demo** | A public landing page at `/`, and `/demo` — a seeded, read-only workspace anyone can browse before signing up. |

---

## 2. Stack

| Layer | Technology |
| --- | --- |
| Build / dev server | Vite 8 with `@cloudflare/vite-plugin` (runs the real Worker in Miniflare during `dev`) |
| UI | React 19, React Router 8, Tailwind CSS 4 (`@theme` tokens), `motion` for transitions, `lucide-react` icons, `@dnd-kit` for the deal board |
| Data fetching | TanStack Query 5 (queries + mutations with key invalidation) |
| API | Hono 4 on a Cloudflare Worker (`src/worker/index.ts`) |
| Database | Cloudflare D1, schema created on demand (`src/worker/db.ts`) |
| Object storage | Cloudflare R2, binding `FILES` |
| Auth | None — a single local workspace owner plus a same-origin guard |
| Language | TypeScript, strict mode, `noUnusedLocals`/`noUnusedParameters` |
| Tests | `node:test` against a real Worker: `node scripts/test.mjs` (tenant-SQL lint, migrate, dev server, 241 tests) |
| Hosting | Cloudflare Workers + static assets (`wrangler deploy`); `deploy.json` is an optional prebuilt upload manifest |

---

## 3. Getting started

### Prerequisites

- Node 20+ and a package manager (the repo carries a `bun.lock`, but npm works too).
- No local Cloudflare account is needed for `dev`: `@cloudflare/vite-plugin` runs Miniflare and creates the `DB`/`FILES` bindings from `wrangler.jsonc`.

### Install and run

```sh
bun install          # or: npm install --no-package-lock
npm run migrate      # create/upgrade the local D1 schema (migrations/*.sql)
bun run dev          # or: npm run dev   → http://localhost:5173
```

Every `/api/*` request must carry a Firebase ID token (`Authorization: Bearer <id token>`); there is no anonymous mode. The Worker verifies the token, keeps the `users` row in step with the provider, and resolves the workspace from `memberships`. First sign-in provisions a personal workspace with sample data. The React app signs in through Firebase (Google or email) and sends that token on every call — see §8.

### Scripts

| Command | Description |
| --- | --- |
| `dev` | `vite --host 0.0.0.0` — SPA + Worker + local D1/R2 on port 5173 |
| `build` | `vite build` (emits `dist/client` and `dist/crm/index.js`), then `scripts/postbuild.mjs` strips hidden files and `*.map` from `dist/` |
| `migrate` | `node scripts/migrate.mjs` — applies pending `migrations/*.sql` to the local D1 |
| `migrate:remote` | same runner against the deployed D1 (needs wrangler auth) |
| `preview` | `vite preview` (static assets only; no Worker) |
| `typecheck` | `tsc --noEmit` |
| `test` | `node scripts/test.mjs` — migrate, start Vite on `127.0.0.1:5299`, run `node --test` serially |
| `seed` | `node scripts/seed-demo.mjs` — idempotently creates the two populated demo workspaces (`Acme Robotics`, `Northwind Studio`) in local D1 |

> The suite is plain `node:test` (`scripts/test.mjs` starts the Worker and runs every `tests/*.test.mjs` serially); Bun is not required.

---

## 4. Project structure

```
.
├── index.html                  # SPA entry, mounts /src/main.tsx
├── package.json
├── vite.config.ts              # react + tailwind + cloudflare plugins, port 5173
├── wrangler.jsonc              # Worker config: main, compatibility date, DB/FILES bindings
├── deploy.json                 # optional prebuilt upload manifest (dist/crm + dist/client)
├── tsconfig.json
├── migrations/
│   └── 0001_baseline.sql       # full schema, applied by npm run migrate
├── scripts/
│   ├── migrate.mjs             # applies migrations/*.sql to local or remote D1
│   └── postbuild.mjs           # cleans dist/ before upload
├── public/
│   └── favicon.svg
├── src/
│   ├── main.tsx                # createRoot + StrictMode
│   ├── styles.css              # Tailwind theme tokens, base layer, utilities
│   ├── shared/
│   │   └── types.ts            # contract shared by Worker and app
│   ├── worker/
│   │   ├── index.ts            # Hono app, route mounting, onError/notFound
│   │   ├── env.ts              # Env bindings + Hono Variables/AppContext
│   │   ├── auth.ts             # workspace owner, same-origin guard, privateJson
│   │   ├── db.ts               # schema, ensureSchema, requireDb, mappers, SELECT fragments
│   │   ├── seed.ts             # sample companies/contacts/deals/tasks/notes
│   │   └── routes/
│   │       ├── workspace.ts    # /me, workspace CRUD, overview, search
│   │       ├── contacts.ts
│   │       ├── companies.ts
│   │       ├── deals.ts
│   │       ├── tasks.ts
│   │       ├── activities.ts
│   │       └── files.ts        # uploads, downloads, avatars
│   └── app/
│       ├── App.tsx             # QueryClient, Router, setup gate
│       ├── components/
│       │   ├── Shell.tsx       # sidebar, mobile nav, ⌘K hook
│       │   ├── CommandPalette.tsx
│       │   ├── ui.tsx          # Button, Input, Badge, Dialog, Drawer, Menu, Toast, Avatar…
│       │   ├── forms.tsx       # contact/company/deal/task forms
│       │   ├── records.tsx     # ActivityFeed, NoteComposer, FilesPanel
│       │   └── charts.tsx      # bar chart, stage bars, sparkline
│       ├── lib/
│       │   ├── api.ts          # fetch wrapper, ApiError, query + mutation hooks
│       │   ├── format.ts       # money, dates, relative time
│       │   └── cx.ts           # class name join
│       └── pages/
│           ├── Overview.tsx    Contacts.tsx     ContactDetail.tsx
│           ├── Companies.tsx   CompanyDetail.tsx
│           └── Deals.tsx       Tasks.tsx        Settings.tsx
└── tests/
    └── auth.test.ts
```

---

## 5. Architecture

```
Browser (React SPA, TanStack Query)
   │  same-origin fetch  /api/*
   ▼
Cloudflare Worker  (src/worker/index.ts — a Hono app)
   ├─ GET /api/health                               (public)
   ├─ GET /api/invitations/:token                   (public preview)
   ├─ /api/demo/*                                   (public, read-only demo)
   └─ /api/* sub-app: requireDb → requireAuth → permission → route
        requireDb:   503 when DB is missing, ensureSchema() once per isolate
        requireAuth: verify Firebase ID token, upsert users, resolve workspace,
                     refuse cross-origin mutations
   ├─ D1  (env.DB)      SQL, rows scoped by workspace_id
   ├─ R2  (env.FILES)   objects under <workspace_id>/<uuid>
   └─ cron 0 3 * * *    resetDemoWorkspace: clear + reseed /api/demo
   │
   └─ fallback: env.ASSETS.fetch(request)  → SPA (single-page-application routing)
```

- **One deployment unit.** `wrangler.jsonc` sets `run_worker_first: true`, so `/api/*` hits the Worker and everything else falls through to static assets. The `notFound` handler does the same for unknown paths, which gives client-side routes their SPA fallback.
- **Versioned migrations.** `migrations/*.sql` own the schema, applied with `npm run migrate` (local) or `npm run migrate:remote` and recorded in `schema_migrations`. The Worker performs no DDL: `requireDb` compares the applied version with `SCHEMA_VERSION`, memoised per isolate in a `WeakMap`, and answers `503 migration_required` when the database is behind. Never edit an applied migration; add the next number.
- **Bindings are optional by design.** `Env.DB` and `Env.FILES` are optional in types; a missing DB returns `503 database_missing`, a missing bucket a `503 storage_missing` for file routes, and the UI shows the setup screen instead of crashing.

---

## 6. Data model

Every workspace-owned table carries `workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE`, and every query filters on the id resolved from the caller's membership — never from a header, query string or body. `owner_sub` no longer exists in the schema (migration 0008 removed it). Ids are UUIDs (`crypto.randomUUID()`); timestamps are epoch milliseconds except `close_date` (ISO `YYYY-MM-DD`).

**Migration C (0008) is applied.** `workspace_records` was renamed to `workspaces`, every tenant table was rebuilt without `owner_sub` and with a NOT NULL `workspace_id` plus foreign keys, and the legacy owner-keyed `workspaces` table was dropped. `workspaces.legacy_owner` records where an upgraded workspace came from; it is provenance only and is never read when handling a request. `scripts/verify-workspace-migration.mjs` still snapshots and verifies both shapes (it detects the columns present).

### Multi-user tables
| Table | Purpose |
| --- | --- |
| `users` | Identity-provider subject (`uid`), email, name, picture, `status` (`active`/`deactivated`) |
| `workspaces` | Workspace as tenancy key: `id`, `name`, `demo_mode`, `record_visibility`, `timezone` (IANA, drives month boundaries), `seeded_at`, `legacy_owner` |
| `memberships` | `(workspace_id, user_id)` PK with `role` (`owner`/`admin`/`member`/`viewer`) and `status` |
| `invitations` | Single-use hashed token, role, expiry, status, inviter/acceptant |
| `audit_events` | Actor, action, target, JSON metadata, timestamp — admin-only viewer |

Design, permission matrix and migration/rollback plan: `docs/multiuser-design.md`.

### `workspaces`
| Column | Type | Notes |
| --- | --- | --- |
| `id` | TEXT PK | `ws-` + hex of the first owner's uid |
| `name` | TEXT | Editable in Settings |
| `timezone` | TEXT NOT NULL DEFAULT `'UTC'` | IANA zone; `/overview` buckets wins and the revenue chart on it |
| `seeded_at` | INTEGER | When sample data was inserted |
| `created_at` | INTEGER | |

### `companies`
`id` PK, `workspace_id`, `name`, `domain`, `industry`, `size`, `location`, `hue` (derived from name, used for the colour mark), `assignee_id`, `created_by`, `updated_by`, `created_at`, `updated_at`.
Indexes: `(workspace_id, name)`.

### `contacts`
`id` PK, `workspace_id`, `company_id`, `first_name`, `last_name`, `email`, `phone`, `title`, `status` (`lead | active | customer | churned`), `avatar_key` (R2 key), `hue`, `last_activity_at`, `assignee_id`, `created_by`, `updated_by`, `created_at`, `updated_at`.
Indexes: `(workspace_id, last_activity_at DESC)`, `(workspace_id, company_id)`, `(workspace_id, last_name, first_name)`.

### `deals`
`id` PK, `workspace_id`, `title`, `company_id`, `contact_id`, `value` (integer, whole currency units), `stage` (a stage *key* of its pipeline; the defaults are `lead | qualified | proposal | negotiation | won | lost`), `pipeline_id`, `position` (REAL, orders cards within a stage), `close_date`, `version` (optimistic-concurrency token), `assignee_id`, `created_by`, `updated_by`, `created_at`, `updated_at`, `custom_data` (JSON text).
Indexes: `(workspace_id, stage, position)`, `(workspace_id, pipeline_id, stage)`.

### Custom fields, pipelines and lead forms

| Table | Purpose |
| --- | --- |
| `custom_fields` | `id`, `workspace_id`, `entity_type` (`contact`/`company`/`deal`), `key` (derived from the label, immutable), `label`, `type` (`text`/`number`/`date`/`select`/`multiselect`/`boolean`), `options` (JSON), `required`, `position`, `created_at`. Unique on `(workspace_id, entity_type, key)` |
| `pipelines` | `id`, `workspace_id`, `name`, `is_default`, `position`. One default per workspace; it cannot be deleted, and a pipeline that still holds deals cannot be either |
| `pipeline_stages` | `id`, `pipeline_id`, `workspace_id`, `key`, `label`, `probability` (0–100), `position`, `color`. A stage that still holds deals cannot be removed |
| `lead_forms` | `id`, `workspace_id`, `name`, `slug` (unique), `fields` (JSON), `redirect_url`, `honeypot`, `active`, `create_deal`, `owner_id`, `created_at` |
| `lead_form_submissions` | `id`, `workspace_id`, `lead_form_id`, `contact_id`, `payload` (JSON), `created_at` |

`contacts`, `companies` and `deals` carry `custom_data TEXT NOT NULL DEFAULT '{}'`. Migration `0010_depth_features.sql` creates all of this and backfills a default pipeline (with the six shipped stages) and `deals.pipeline_id` for existing workspaces.

### Automation tables and columns

| Table | Purpose |
| --- | --- |
| `email_templates` | `id`, `workspace_id`, `name`, `subject`, `body`, `created_by`, timestamps. Body is plain text with merge tags |
| `sequences` | `id`, `workspace_id`, `name`, `active`, timestamps |
| `sequence_steps` | `id`, `sequence_id`, `workspace_id`, `position`, `delay_days`, `template_id`, `create_task`. Unique on `(sequence_id, position)` |
| `sequence_enrollments` | `id`, `workspace_id`, `sequence_id`, `contact_id`, `deal_id`, `current_step`, `next_run_at`, `status` (`active`/`paused`/`completed`/`stopped`), `stopped_reason`. Indexed on `(status, next_run_at)` for the cron walk, with a partial unique index that makes re-enrolling a live contact a no-op |
| `notifications` | `id`, `workspace_id`, `user_id`, `type` (`mention`/`rotting`/`sequence`), `title`, `body`, `link`, `read_at`, `created_at` |

`deals` gained `next_step`, `next_step_at` and `rot_flagged_at`; `activities` gained `direction` (`in`/`out`); `workspaces` gained `rot_days` (default 14). Migration `0011_automation.sql` adds all of it.

### Differentiator tables

| Table | Purpose |
| --- | --- |
| `goals` | `id`, `workspace_id`, `period` (`month`/`quarter`), `metric` (`revenue`/`deals_won`), `target`, `user_id` (NULL = workspace). Unique on `(workspace_id, period, metric, COALESCE(user_id, ''))` so saving retargets |
| `share_links` | `id`, `workspace_id`, `entity_type` (`deal`/`company`), `entity_id`, `token_hash` (unique), `expires_at`, `created_by`, `revoked_at`. The raw token is never stored |
| `webhooks` | `id`, `workspace_id`, `url`, `events` JSON, `secret`, `active` |
| `webhook_deliveries` | one row per attempt: `event`, `payload`, `attempts`, `next_attempt_at`, `status` (`pending`/`delivered`/`failed`), `last_error`. Indexed on `(status, next_attempt_at)` for the cron walk |
| `ai_usage` | `(workspace_id, day)` → `count`, incremented with a guarded upsert so the cap cannot be exceeded |

Migration `0012_differentiators.sql` adds these plus the audit actor index.

### Free-plan usage

| Table / column | Purpose |
| --- | --- |
| `usage_counters` | `(workspace_id, period, metric)` → `count`. `period` is a UTC day; `metric` is `requests`, `writes`, `reads`, `r2_bytes`, `ai_calls` or `emails`. Incremented with an atomic upsert; the platform kill switch sums the same rows for the day. Indexed on `(period, metric)` |
| `contacts.avatar_bytes` | the stored avatar's size, so the 500 MB file cap includes avatars and replacing one returns the old bytes |

Migration `0013_usage_limits.sql` adds these, so `SCHEMA_VERSION` is 13.

### `activities`
`id` PK, `workspace_id`, `kind` (`note | call | email | meeting | stage | file | created`), `body`, `contact_id`, `deal_id`, `company_id`, `actor_id`, `created_at`.
Indexes on `(workspace_id, created_at DESC)`, `(workspace_id, contact_id, created_at DESC)`, `(workspace_id, deal_id, created_at DESC)`.

### `tasks`
`id` PK, `workspace_id`, `title`, `due_at`, `done_at` (NULL = open), `contact_id`, `deal_id`, `assignee_id`, `created_by`, `updated_by`, `created_at`.

### `files`
`id` PK, `workspace_id`, `key` (R2 object key), `name`, `size`, `mime`, `contact_id`, `deal_id`, `company_id`, `uploaded_by`, `created_at`.

**Relationships and deletes:** `workspace_id` is a foreign key to `workspaces` (`ON DELETE CASCADE`) and `company_id`/`contact_id`/`deal_id` reference their tables (`ON DELETE SET NULL`). Deleting a contact nulls `tasks.contact_id` / `deals.contact_id` and deletes its activities and file rows (plus R2 objects). Deleting a company nulls references on contacts, deals and activities. Deleting a deal does the same for its activities and files.

---

## 7. API reference

Base path `/api`. All responses are JSON unless a file is streamed. Every `/api/*` response carries `Cache-Control: private, no-store`.

### Public

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok, status, appVersion, instanceId, schemaVersion, appliedSchemaVersion, checkedAt, checks }` — no customer data (see §14) |
| `GET` | `/api/invitations/:token` | Invitation preview: `{ workspaceName, role, email, inviterName, expiresAt }` — the only invitation data an unsigned-in visitor may see |
| `GET` | `/f/:slug` | A lead form rendered as minimal HTML (embeddable: `frame-ancestors *`, no `X-Frame-Options`); `404` when the form is missing or inactive |
| `GET` | `/api/public/share/:token` · `/s/:token` | A shared deal/company as JSON or a standalone HTML page; the token is the only credential. `404` when expired, revoked or unknown |
| `POST` | `/api/public/forms/:slug` | A lead submission (JSON or form-encoded) from any origin and without a token: honeypot field `company_website`, 10 requests/min per IP (`429 rate_limited`), creates a contact (+ optional deal) and a submission row, `404` when inactive |
| `GET` `POST` … | `/api/demo/*` | The public read-only demo. Same routers as the workspace API mounted under `/api/demo`, resolved to one fixed workspace (`demo_mode = 1`). Every non-`GET` returns `403 read_only_demo`. `GET /api/demo/me` is the demo's own `/me`. |

### Workspace routes (`requireDb` → `requireAuth` → `requirePermission` → `rateLimit`)

Identity comes from one provider (`src/worker/identity.ts`); the workspace comes from the membership table (`src/worker/tenancy.ts`). A fresh install creates its `users`, `workspace_records` and `memberships` rows — and seeds sample data — on the first request, and every write carries `workspace_id`. Client-supplied workspace ids (`X-Workspace-Id`, query strings) are ignored.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/me` | `{ user, workspace: { id, name, role, seededAt, timezone, onboarded, demoMode }, capabilities }`; the workspace already exists by the time this runs |
| `POST` | `/api/workspace/provision` | Onboarding: `{ name, timezone?, sampleData?, invites?: [{ email, role }] }`. Renames the resolved workspace, clears it when `sampleData: false` (seeds it when it was never seeded), sets `onboarded_at` and issues the invitations in one call. Owner/admin only |
| `GET` | `/api/members` | Active members `{ id, name, role, isYou, email? }` — powers assignee pickers and attribution; `email` only for owner/admin |
| `PATCH` | `/api/members/:id` | `{ role }` — owner/admin only. An admin cannot touch or mint an owner, nobody raises their own role, and demoting the last owner is `409 last_owner` |
| `DELETE` | `/api/members/:id` | Deactivates the membership (records stay); the next request from that person is `403 access_revoked`. Admins cannot remove an owner; the last owner cannot be removed |
| `PATCH` | `/api/workspace` | `{ name, timezone? }` (name ≤ 60 chars, timezone must be IANA) |
| `POST` | `/api/workspace/reset` | Clears then re-seeds sample data |
| `DELETE` | `/api/workspace/data` | Deletes every record in the workspace |
| `GET` | `/api/overview` | KPIs, `revenueSeries` (6 months), `stageTotals`, `recentActivity` (8), `upcomingTasks` (6) |
| `GET` | `/api/search?q=` | Grouped, up to 5 contacts, 5 companies, 5 deals |
| `GET` | `/api/search?type=contacts\|companies\|deals&q&page&pageSize` | "View all" mode: `Page` of one type |
| `GET` | `/api/contacts?q&status&companyId&sort=activity\|name&page&pageSize` | `Page<Contact>` (default 25, max 100) |
| `GET` | `/api/contacts/:id` | `{ contact, activities, activityTotal, deals, files }` |
| `POST` | `/api/contacts` | `firstName` required; logs a `created` activity |
| `PATCH` | `/api/contacts/:id` | Partial update (fields omitted are preserved) |
| `DELETE` | `/api/contacts/:id` | Cascades as described above, deletes R2 files |
| `GET` | `/api/companies?q&sort=name\|recent&page&pageSize` | `Page<Company>` with `contactCount`, `dealCount`, `openValue` |
| `GET` | `/api/companies/:id` | `{ company, contacts, deals, activities, activityTotal }` |
| `POST` `PATCH` `DELETE` | `/api/companies[/:id]` | `name` required on create; delete nulls references |
| `GET` | `/api/deals?perStage=` | Board: `{ items, hasMore: {stage: bool}, perStage }` (60 default, 200 max per stage) |
| `GET` | `/api/deals?stage=&cursor=&limit=` | One column: `{ items, nextCursor }`, cursor is `<position>\|<id>` |
| `GET` | `/api/deals?view=list&page&pageSize` | `Page<Deal>` ordered by `updated_at` (50 default) |
| `GET` | `/api/deals/:id` | `{ deal, activities, activityTotal, files }` |
| `POST` | `/api/deals` | `title` required; new cards go to the top of the stage |
| `PATCH` | `/api/deals/:id` | Partial; a stage change appends a `stage` activity. Move mode: send `{ stage, afterId, beforeId, version }` and the server computes the position between those neighbours, rebalancing the stage when the gap is too small. A stale `version` or a vanished neighbour returns `409` with the current deal (`stale_write`, `neighbour_moved`, `invalid_neighbour`) |
| `DELETE` | `/api/deals/:id` | Cascades activities, files, task links |
| `GET` | `/api/tasks?status=open\|done\|all&q&contactId&dealId&page&pageSize` | `Page<Task>`: open first, then due date |
| `GET` | `/api/activities?contactId\|dealId\|companyId&page&pageSize` | `Page<Activity>`; one filter is required (400 otherwise) |
| `POST` `PATCH` `DELETE` | `/api/tasks[/:id]` | `PATCH` accepts `{ done: boolean }` to set/clear `done_at` |
| `POST` | `/api/activities` | `{ kind, body, contactId?, dealId? }`; bumps `last_activity_at` |
| `DELETE` | `/api/activities/:id` | |
| `GET` `POST` | `/api/custom-fields?entity=` | Definitions for the workspace (`{ items }`); create `{ entityType, label, type, options?, required? }`, owner/admin only. `PATCH`/`DELETE /api/custom-fields/:id` also owner/admin; a delete strips the key from every record |
| `GET` `POST` | `/api/pipelines` | `{ items: Pipeline[] }` with `stages` and a `forecast` (`openCount`, `openValue`, `weightedValue`); create `{ name, stages? }`, owner/admin only |
| `PATCH` `DELETE` | `/api/pipelines/:id` | Rename/reorder or delete (409 `pipeline_default`, `pipeline_in_use`) |
| `PUT` | `/api/pipelines/:id/stages` | Replaces the stage list (`{ stages: [{ key?, label, probability, color? }] }`, ≥ 2, unique keys); 409 `stage_in_use` if a removed key still holds deals |
| `GET` `POST` | `/api/lead-forms` | The workspace's forms (`{ items }`) and their public URLs; create `{ name, slug?, fields?, redirectUrl?, honeypot?, createDeal? }` |
| `PATCH` `DELETE` | `/api/lead-forms/:id` | Edit (including `active`) or delete a form |
| `GET` | `/api/lead-forms/:id/submissions` | `{ items: LeadFormSubmission[] }` — the payload, contact and time of each submission |
| `GET` `POST` | `/api/email-templates` | `{ items: EmailTemplate[] }`; create `{ name, subject, body }` (owner/admin) |
| `PATCH` `DELETE` | `/api/email-templates/:id` | Edit or delete a template (owner/admin) |
| `POST` | `/api/email-templates/:id/preview` | `{ contactId, dealId? }` → `{ subject, text, html }` rendered for that record; the HTML body is escaped |
| `POST` | `/api/email-templates/:id/send` | `{ contactId, dealId? }` → `{ sent, reason?, subject, text, mailto }`. Sends through Brevo/Resend when a key is set, records an outbound `email` activity, and otherwise returns a `mailto:` draft |
| `GET` `POST` | `/api/sequences` | Cadences with their steps and live enrollment count; create `{ name, active?, steps: [{ delayDays, templateId, createTask }] }` (owner/admin, ≤ 10 steps) |
| `PATCH` `DELETE` | `/api/sequences/:id` | Rename, pause/resume, replace steps, or delete (owner/admin) |
| `POST` | `/api/sequences/:id/enroll` | `{ contactIds[], dealId? }` → creates enrollments scheduled at `now + step 0 delay`; an already-active pair is skipped rather than duplicated |
| `GET` | `/api/sequences/enrollments?contactId=&dealId=` | `{ items: SequenceEnrollment[] }` with the cadence name and current step |
| `POST` | `/api/sequences/enrollments/:id/stop` | Stops one enrollment by hand |
| `GET` | `/api/notifications` | `{ items: Notification[], unread }` — the latest 20 for the caller, with an unread count; polled every 30 s |
| `POST` | `/api/notifications/:id/read` · `/api/notifications/read-all` | Marks one notification, or all of them, read |
| `PATCH` | `/api/workspace/automation` | `{ rotDays }` — the workspace's rotting threshold (owner/admin) |
| `GET` | `/api/forecast?period=month\|quarter` | `{ period, start, end, weighted, bestCase, committed, openCount, wonCount, byPipeline[], byOwner[] }` |
| `GET` `POST` | `/api/goals?period=` | Goals with their computed `actual`; save `{ period, metric, target, userId? }` (owner/admin, upserts the scope) |
| `PATCH` `DELETE` | `/api/goals/:id` | Retarget or remove a goal (owner/admin) |
| `GET` | `/api/audit?page&pageSize&actorId&action` | `{ items, total, page, pageSize, hasMore }` — owner/admin only (`manage_audit`) |
| `GET` `POST` | `/api/share-links` | Active and revoked links with their entity label; create `{ entityType, entityId, ttlDays }` → `{ link, url: '/s/<token>' }` (owner/admin) |
| `DELETE` | `/api/share-links/:id` | Revokes the link (the row and its audit trail stay) |
| `GET` | `/api/public/share/:token` | The redacted public payload; `404` when expired, revoked, unknown or the record is gone |
| `GET` | `/s/:token` | The same payload as a standalone HTML page (`noindex`) |
| `GET` `POST` | `/api/webhooks` | List (never the secret) and create `{ url, events, active? }` → returns the signing secret once (owner/admin) |
| `PATCH` `DELETE` | `/api/webhooks/:id` | Pause/resume, change URL or events, delete (owner/admin) |
| `POST` | `/api/webhooks/:id/test` | Queues one `ping` delivery for the next cron run |
| `POST` | `/api/ai/draft` | `{ type: followup\|summary\|next_step, recordType, recordId }` → `{ text, remaining }`; `503 ai_unavailable` without the binding, `429 plan_limit` past the daily cap, `503 service_busy` while the deployment is degraded |
| `GET` | `/api/usage` | The free-plan snapshot: `{ day, resetsAt, degraded, records, storage, members, aiCalls, emails, webhooks }`, each meter `{ used, limit, unit }` |
| `GET` | `/api/duplicates?entity=contacts\|companies` | `{ entity, scanned, clusters }`; clusters carry `reason` (`email`/`phone`/`domain`/`name`), the shared `key` and `records` (≤ 500 rows scanned) |
| `POST` | `/api/merge` | `{ entity, primaryId, mergeIds: string[] }` (≤ 20). Moves children, fills blanks, deletes the secondaries and returns `{ merged, primaryId, record }`. Owner/admin or the record owner; a foreign id is `404` |
| `POST` | `/api/import/contacts\|companies\|deals` | multipart `file` (CSV ≤ 2 MB, ≤ 2,000 rows). Without `commit` it returns `{ columns, mapping, targets, rows (10), total }`; with `commit=1` and a `mapping` JSON it imports in batches of 50 and returns `{ created, skipped, errors: [{ row, message }] }` |
| `GET` | `/api/export/:entity.csv` | `contacts`, `companies` or `deals` as a UTF-8 CSV of the caller's workspace, with the custom-field columns appended |
| `POST` | `/api/files` | multipart: `file` + one of `contactId`/`dealId`/`companyId`; ≤ 10 MB |
| `GET` | `/api/files/:id` | Streams the object; `?download` forces `attachment` |
| `DELETE` | `/api/files/:id` | Deletes the row and the R2 object |
| `PUT` | `/api/files/avatar/:contactId` | multipart `file`; images only, ≤ 4 MB; replaces the previous avatar |
| `GET` | `/api/files/avatar/:contactId` | Streams the avatar (`private, max-age=300`) |

### Errors

Every failure returns one envelope, never cached:

```json
{ "error": "validation_error", "message": "Check the highlighted fields.", "fields": { "firstName": "Required." } }
```

| Status | Codes | Meaning |
| --- | --- | --- |
| `400` | `validation_error`, `invalid_json`, `invalid_assignee`, `cross_workspace_link` | A field failed the shared schema, the body is not JSON, the assignee is not an active member, or a link points outside the workspace |
| `401` | `unauthenticated` | The identity provider returned no user |
| `403` | `forbidden`, `access_revoked`, `read_only_demo` | Mutation from a foreign/absent Origin, a deactivated account/membership, or any write against `/api/demo/*` |
| `404` | `not_found` | Record not found (or not owned by this workspace) |
| `409` | `stale_write`, `neighbour_moved`, `invalid_neighbour`, `idempotency_conflict`, `conflict`, `pipeline_default`, `pipeline_in_use`, `stage_in_use` | Concurrent edit lost the race; the body carries the current record where useful. The last three refuse deleting the default pipeline, a pipeline that still holds deals, or a stage that still holds deals |
| `402` | `plan_limit` | Free-plan capacity reached (records, members, storage, webhooks); body carries `metric`, `limit`, `used`, `resetsAt` |
| `429` | `rate_limited`, `plan_limit` | Too many requests (per action; 20/min per IP on a public lead form; 10 failed sign-ins/min per IP), or a daily free-plan allowance (AI drafts, emails) is spent; `Retry-After` and `X-RateLimit-*`/`resetsAt` are set |
| `413` | `payload_too_large` | Upload over the size limit |
| `500` | `internal_error` | Generic message only — no SQL, stack traces or record data |
| `503` | `database_missing`, `storage_missing`, `migration_required`, `service_busy`, `ai_unavailable` | Setup/migration problem; the deployment paused expensive work for the day (`Retry-After` set); or Workers AI is not configured |

**Assignment UI.** Contact, company and deal detail views and the deal drawer show an assignee picker, an `Assigned to … · Added by … · Updated by …` line, and activity timelines name the actor. Contacts and the deals list have row checkboxes with a bulk-assign bar that calls `/assign`. The pickers read `GET /api/members`.

**Assignment and attribution.** Companies, contacts, deals and tasks carry `assignee_id`, `created_by` and `updated_by` (activities: `actor_id`; files: `uploaded_by`), and every record response includes them. `assigneeId` is accepted on create/update for those four record types and must be an active member of the workspace (`400 invalid_assignee`). Lists accept `assignee=mine|unassigned|<userId>`. `POST /api/contacts/assign` and `POST /api/deals/assign` take `{ ids: string[], assigneeId: string | null }` (1–200 ids) and update only rows in the caller's workspace; a member may only reassign records they created or are assigned to. Links between records are checked against the workspace (`400 cross_workspace_link`).

**Permissions.** `src/worker/permissions.ts` holds the role matrix from `docs/multiuser-design.md` §5 and is mounted as `requirePermission` in front of every API route: the HTTP method picks the action (GET/HEAD view, POST create, PATCH/PUT update, DELETE delete) and the resolved workspace's role decides. Members may update and delete only records they created or are assigned to (`forbidRecord` in each delete handler, reading `created_by`/`actor_id`/`uploaded_by` and `assignee_id`); viewers are read-only; `POST /api/workspace/reset` and `DELETE /api/workspace/data` additionally require `destructive`, i.e. the owner.

**Validation** lives in `src/shared/schemas.ts` and is used by the Worker and the forms. Only whitelisted fields are read, so `owner_sub`, ids, timestamps and `version` cannot be mass-assigned.

**Idempotency.** `POST /api/contacts`, `/companies`, `/deals`, `/tasks` and `/activities` accept an `Idempotency-Key` header (8–128 chars, `A-Za-z0-9._:-`). A replay returns the original status and body with `Idempotency-Replayed: true`; a duplicate that arrives while the first is still running gets `409 idempotency_conflict`. Keys are scoped per workspace and expire after 24 h.

---

## 8. Security model

**Authentication.** Every `/api/*` request must present `Authorization: Bearer <Firebase ID token>`. `requireAuth` verifies it with `firebase-auth-cloudflare-workers` (audience = `FIREBASE_PROJECT_ID`, issuer `https://securetoken.google.com/<project>`, expiry and `auth_time` checked, Google's public keys cached in `PUBLIC_JWK_CACHE_KV`), then upserts `users` from `uid`/`email`/`name`/`picture` and resolves the workspace from `memberships`. Missing or invalid token → `401 unauthenticated`; no token is ever inferred from a header, cookie or body. `FIREBASE_AUTH_EMULATOR_HOST` accepts unsigned emulator tokens and is for local development only (the test runner sets it through Cloudflare's local-only `.dev.vars`).

The React app has no sign-in screen yet: it must attach the ID token from the Firebase JS SDK before browser traffic will be accepted. That is the remaining frontend step.

Rules enforced in code:

- **Tenancy.** Every statement filters `workspace_id = c.get('workspace').id`, resolved from the caller's active membership; ids used in queries come from that resolution, never from the client. Cross-workspace ids answer `404`.
- **Same-origin mutations.** `requireUser` rejects non-GET/HEAD requests when the `Origin` header is missing or does not match the request origin → `403`.
- **Private caching.** `privateJson()` and the `requireUser` middleware set `Cache-Control: private, no-store`; file responses do the same (`avatars: private, max-age=300`).
- **Files addressed by row id.** R2 keys are `<workspace_id>/<uuid>` (avatars `<workspace_id>/avatars/<contactId>/<uuid>`), and a download first looks up the D1 row inside the caller's workspace — a key is never accepted from the client. Responses set `X-Content-Type-Options: nosniff` and a sanitised `Content-Disposition` filename.
- **Input hygiene.** `src/shared/schemas.ts` validates every write (types, lengths, enums, dates) and is shared with the forms; over-long input is rejected, never silently cut; search terms strip `%` and `_`; all SQL is parameterised; only whitelisted fields are readable, so `owner_sub`, ids, timestamps and `version` cannot be mass-assigned.
- **Security headers.** Every response (HTML, JS, JSON, downloads) carries CSP (`default-src 'self'`, `script-src 'self'` in production, `object-src 'none'`, `frame-ancestors 'none'`, and `frame-src` limited to Google's sign-in hosts plus the project's own `<project>.firebaseapp.com` auth domain — the frame the popup handshake needs), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, COOP/CORP `same-origin`, and HSTS over HTTPS. No CORS headers are emitted and the app sets no cookies.
- **Share links.** Only a SHA-256 hash of the token is stored, so a database dump cannot be replayed. Payloads are built from an explicit field list; contact emails, phones, activity notes and custom data never appear. The page sends `noindex` and `no-store`.
- **Webhooks.** The URL guard is lexical (https only, public hostname, no credentials, private/loopback/link-local/metadata ranges). Deliveries are signed with HMAC-SHA256 over the exact body with a per-webhook secret shown once, and the queue is claim-guarded so a retried cron run cannot double-send.
- **Audit and AI.** The audit log is owner/admin only (`manage_audit`), scoped to the resolved workspace. AI prompts are built from the caller's record and its own activities (workspace-filtered); the daily counter is a guarded upsert, so two concurrent requests cannot exceed the cap.
- **Automation.** Templates, cadences and notifications are scoped like every other table: the cron jobs select `workspace_id` from the row they act on and write with it, and the per-record endpoints resolve the record inside the caller's workspace first. Template/sequence edits require `manage_settings`; previewing and sending need only membership. Brevo/Resend keys are Worker secrets read from `env`, never sent to the browser or logged. Mention parsing only notifies users who are active members of the same workspace.
- **Rate limiting.** Fixed-window counters with whole-minute windows: mutate 300/min, search 120/min, `/api/overview` 60/min, uploads 30/min, all keyed by workspace + user; public lead forms 20/min and failed sign-ins 10/min, keyed by client IP (the `public` namespace for sign-ins). Unauthenticated attempts are counted in isolate memory, so a rejected sign-in or form post costs **no D1 write**: the shared row is read once per address per window and written once when the window is first exceeded. The authenticated buckets increment `rate_limits` per allowed request, and once a window is exhausted further retries are refused from memory without another write. Over the limit → `429 rate_limited` with `Retry-After`, `X-RateLimit-Limit/Remaining/Reset`.
- **Tenant SQL lint.** `scripts/check-tenant-sql.mjs` walks every SQL literal in `src/worker` and fails if a statement touching a workspace-owned table does not filter `workspace_id`; the only exceptions are lines annotated `// tenant-global:` with the unguessable secret that reaches the row (`lead_forms.slug`, the cron's delivery id). It runs first in `npm test`, so a query that forgets the predicate cannot merge.
- **Uploads.** The stored MIME is sniffed from the bytes (PNG/JPEG/GIF/WebP/PDF/ZIP/text/CSV); a declared image whose bytes are not an image is refused; only raster images render `inline`, everything else is `attachment`; keys are server-generated `<owner>/<uuid>`. Malware is not scanned — decision and residual risk in `docs/decisions.md` (D-009) and `docs/threat-model.md`.
- **Error handling.** `app.onError` logs and returns `{ error: 'internal_error', message: 'Something went wrong.' }`; no stack traces or SQL reach the client.
- **Vulnerability scan.** `npm run audit` queries OSV for every installed version and fails on HIGH/CRITICAL; `.github/workflows/security.yml` runs typecheck, build and the scan on push/PR.
- **Runbooks.** `docs/threat-model.md` (T1–T15 with residual risk) and `docs/incident-response.md` (compromise, deletion, failed migration, outage, abuse, backups).

**Invitations.** `POST /api/invitations` (owner/admin) issues a single-use token, stored only as a SHA-256 hash, valid for 7 days; `GET /api/invitations/:token` is public and returns just the workspace name, role and inviter; `POST /api/invitations/:token/accept` requires a verified token whose email matches the invitation. Accepting is deliberately outside the permission matrix so a viewer can accept a promotion.

**Temporary limits.** There is no audit-log viewer yet, and role changes are done in the database. The workspace role matrix (`docs/multiuser-design.md` §5) is enforced for every request.

---

## 9. Frontend notes

- **Auth.** `src/app/lib/firebase.ts` owns the Firebase web SDK (`initializeApp`, `getAuth`, `GoogleAuthProvider`, `signInWithPopup`, `signInWithEmailAndPassword`, `createUserWithEmailAndPassword`, `signOut`, `onIdTokenChanged`). Config comes from `VITE_FIREBASE_*`; without it `firebaseConfigured` is false and `/auth` explains what is missing instead of crashing. `AuthProvider` (`lib/auth.tsx`) tracks the session; `ready` is false until Firebase reports the restored session, which is what the boot skeleton waits for.
- **Gate.** `RequireAuth` renders a skeleton while `ready` is false, then redirects to `/auth?next=<path>` when signed out. Inside it, `WorkspaceGate` resolves `/api/me`: loading → skeleton, error/`503` → `SetupNeeded`, `onboarded: false` **and** `role: owner` → `/onboarding`, else the app in `Shell`. An invitee whose new workspace is still being set up is not asked to name it.
- **Routes.** Public: `/` (landing; redirects signed-in visitors to `/overview`), `/auth`, `/invite/:token`, `/demo/*`. Protected: `/overview`, `/contacts`, `/contacts/:id`, `/companies`, `/companies/:id`, `/deals`, `/tasks`, `/search`, `/settings`, plus `/onboarding`. Unknown paths redirect to `/overview`. The selected deal is a `?deal=<id>` search param so the drawer is shareable.
- **Server state.** All data comes from `src/app/lib/api.ts`. `api<T>()` prefixes `/api`, attaches `Authorization: Bearer <currentUser.getIdToken()>`, and throws `ApiError` with status/message/code. The retry rule lives in import-free `lib/request.ts`: a `401` refreshes the token once and retries; a second `401` (or one with no refresh available) signs out and sends the browser to `/auth?next=…`. Mutation helpers run through `useApiMutation(run, invalidates)` which invalidates the listed query keys on success.
- **Demo.** `/demo/*` mounts the same pages against `/api/demo` (the path decides the base, see `lib/nav.ts` for link targets) in its own `QueryClient`, behind a `Demo — sign up to edit` banner. `api()` refuses non-`GET` requests client-side with the same `read_only_demo` error the Worker returns, so a form shows the message instead of appearing to work.
- **Design tokens.** `src/styles.css` defines the palette, radii, shadows and Inter as `@theme` tokens (`bg`, `surface`, `line`, `fg`, `muted`, `accent`, `success`, `warning`, `danger`, `info`). A global rule applies `corner-shape: squircle`; add `round` for true circles.
- **Primitives.** `components/ui.tsx` holds Button, Input/Field, Badge, Avatar, CompanyMark, Dialog, Drawer, Menu, Toast, Spinner, Skeleton, EmptyState, PageHeader, ConfirmDialog. Reuse them rather than styling ad hoc.
- **Code splitting.** Every route in `src/app/pages` is a `React.lazy` import behind one `<Suspense>` in `App.tsx`; the shell and `ui.tsx` stay eager. Entry chunk ~474 kB, route chunks 3–61 kB (see report 10). Shared helpers go in `src/app/lib`, never in a page, or the split collapses.
- **Query states.** Every page and every overview widget renders loading (`Skeleton`/`Spinner`), empty (`EmptyState`, `compact` inside cards) and failure (`ErrorState`) states. `ErrorState` maps 401/403 to “No access”, 404 to a not-found title, anything else to a retryable “Couldn't load this” with a `Try again` button wired to `refetch`. No page may return `null` while a query is pending or failed.
- **Keyboard.** `Ctrl/⌘ + K` opens the command palette from anywhere in the shell. The sidebar menu holds **Sign out**, which calls `signOut(auth)`, clears the query cache and returns to `/`.

---

## 10. Configuration

### `wrangler.jsonc`

- `main`: `src/worker/index.ts`, `compatibility_date`: `2026-09-29`
- `assets`: binding `ASSETS`, `not_found_handling: single-page-application`, `run_worker_first: true`
- `d1_databases`: binding `DB`, database name `crm` — the committed `database_id` is a placeholder
- `r2_buckets`: binding `FILES`, bucket `crm-files`
- `kv_namespaces`: `PUBLIC_JWK_CACHE_KV` — caches Google's signing keys between requests
- `vars.FIREBASE_PROJECT_ID`: the Firebase project ID tokens must belong to (placeholder committed)
- `triggers.crons`: `*/15 * * * *` (cadence steps and webhook deliveries), `0 7 * * *` (rotting deals) and `0 3 * * *` (nightly demo reset)
- `ai`: binding `AI` (Workers AI). Optional: without it the AI buttons are hidden and `/api/ai/draft` answers `503 ai_unavailable`
- `vars`: `BREVO_API_KEY` or `RESEND_API_KEY` (an optional Worker secret, never client config) turns on real sending; `EMAIL_FROM` sets the sender, which must be a verified address at the provider. Without a key, email actions fall back to a `mailto:` draft
- `observability`: enabled

### Browser config (`.env`, see `.env.example`)

`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID` come from the Firebase console (Project settings → Your apps). They are public identifiers, not secrets. `VITE_FIREBASE_AUTH_EMULATOR_HOST` is local-only and points the SDK at the Auth emulator. `.env` and `.env.local` are gitignored; `.env.example` is committed.

`FIREBASE_PROJECT_ID` in `wrangler.jsonc` must be the same project. For local development against the emulator, `.dev.vars` carries both `FIREBASE_PROJECT_ID` and `FIREBASE_AUTH_EMULATOR_HOST` — the test runner writes and restores that file itself.

To point the app at real resources:

```sh
wrangler d1 create crm            # copy the returned id into wrangler.jsonc
wrangler r2 bucket create crm-files
```

Local dev keeps Miniflare's state under `.wrangler/`.

---

## 11. Deploying

```sh
bun run build          # dist/client + dist/crm/index.js, maps stripped by postbuild
npm run migrate:remote # apply pending migrations to the deployed D1 (after a backup)
npx wrangler deploy    # builds from src/ and uploads with the assets config
```

Deploy order: back up the database, migrate, deploy, smoke test. Deploying before migrating is safe to fail loudly — the app returns `503 migration_required` rather than 500s. `wrangler deploy` reads `wrangler.jsonc`, so the real D1 database id and R2 bucket must exist first (see above). Alternatively, `deploy.json` describes a prebuilt upload: `dist/crm/index.js` as the Worker module plus `dist/client` as assets with SPA routing, for pipelines that accept a JSON manifest.

---

## 12. Testing

```sh
npm test          # 197 tests: starts the Worker dev server on :5299, runs node:test
npm run test:unit # migrations only, no server
```

`scripts/test.mjs` applies migrations, boots `vite` on `127.0.0.1:5299`, runs `node --test` serially against that live Worker, then tears the server down and forwards the exit code. `bun test` is gone: Bun is only a package installer here and its test runner does not work on Windows.

| File | Covers |
| --- | --- |
| `tests/auth.test.mjs` | one owner per workspace, `private, no-store`, same-origin mutations (`403` for missing/foreign/`null` origin), public health, `404 not_found`, security headers, no CORS grant |
| `tests/crud.test.mjs` | create → read → list → update → delete for companies, contacts, deals, tasks and activities; idempotent deletes |
| `tests/relationships.test.mjs` | contact delete unlinks deals/tasks; company delete unlinks contacts/deals; task survives a deal delete |
| `tests/uploads.test.mjs` | magic-byte typing, mislabelled image refusal, SVG refused under every label, hostile filename sanitised (no separators, quotes or newlines in the header), attachment disposition, 10 MB cap, avatar replacement, delete |
| `tests/validation.test.mjs` | required fields, length caps, email/enum/date parsing, number bounds, mass-assignment, idempotency replay |
| `tests/pagination.test.mjs` | window + total, `pageSize` cap, negative page, empty page, sorting, filters, board slices, cursors |
| `tests/ordering.test.mjs` | server-owned positions, stale `409`, invalid neighbour, cross-stage moves, concurrent moves, gap rebalancing |
| `tests/migration.test.mjs` | unique versions, fresh-database apply, idempotent re-run, seeded rows survive |
| `tests/migration-legacy.test.mjs` | seeds an `owner_sub`-era database, snapshots it, applies 0008, runs the verifier (must pass), then deletes a row and expects the verifier to fail |
| `tests/migration-0008.test.mjs` | fresh 0001→0008: no `owner_sub` anywhere, `workspace_id` NOT NULL with foreign keys, schema usable |
| `tests/auth-firebase.test.mjs` | no token / malformed / wrong project / expired → 401; valid token → 200; profile sync; cross-workspace 404 |
| `tests/invitations.test.mjs` | create, preview, accept, expired, reused, wrong email, role limits |
| `tests/schema-version.test.mjs` | `SCHEMA_VERSION` equals the highest migration; a stale database is rejected |
| `tests/timezone.test.mjs` | month boundaries in the workspace timezone, including UTC+14/UTC-8 and DST |
| `tests/demo.test.mjs` | `/api/demo/me` without a token, real seeded data, every write refused with `read_only_demo`, the demo kept apart from signed-in workspaces, nightly reset replaces rather than appends |
| `tests/onboarding.test.mjs` | a new workspace starts un-onboarded; `POST /workspace/provision` renames it, keeps or clears sample data, sets `onboarded_at`, issues the invitations, rejects a blank name / bad timezone / >10 invites, and is refused to viewers |
| `tests/tenancy.test.mjs` | provisioning creates user + workspace + owner membership, the seed path leaves no row unowned, provisioning is idempotent, upgraded workspaces are adopted without reseeding, deactivated users are refused |
| `tests/request.test.mjs` | the API client's 401 rule: refresh once and retry with the new token, a second 401 ends the session, no retry without a refreshed token, error codes/fields surfaced, 204 handled |
| `tests/workspace.test.mjs` | `/me` reports the resolved workspace and role; `X-Workspace-Id` and query hints cannot change scope |
| `tests/permissions.test.mjs` | the full 4 × 10 role/action matrix, ownership rules, `uploaded_by`/`actor_id` ownership, `assigned` visibility; then route-level: viewer reads everything and writes nothing (14 write routes), member cannot edit/delete another person’s record, admin cannot touch or mint an owner, last owner gets `409 last_owner`, member/viewer cannot manage members or read the audit log, unauthenticated write is 401 |
| `tests/isolation.test.mjs` | every entity (contact, company, deal, task, activity, file, custom field, pipeline, sequence, goal, webhook, share link, notification, audit row) created in workspace A then probed from workspace B: GET/PATCH/DELETE → 404, rows survive; foreign ids as list filters return nothing; cross-workspace links/uploads/enrolments refused; the demo is its own tenant and read-only |
| `tests/auth-edge-cases.test.mjs` | missing/malformed/expired/foreign-project tokens → 401, profile sync, deactivated user and removed membership → 403 `access_revoked` with no replacement workspace, ten failed sign-ins → 401 then 429 with `Retry-After`, another IP unaffected |
| `tests/security-headers.test.mjs` | CSP/nosniff/frame-ancestors/referrer-policy/CORP on success, 400/401/404, downloads, assets and HTML; only a public form is embeddable; HSTS on `x-forwarded-proto: https`; 300/120/60/30 and 20/min limits enforced with `Retry-After`, counters workspace-scoped on minute-aligned windows |
| `tests/redaction.test.mjs` | emails, bearer/basic credentials, `password=`/`token:`/`api_key=`/`idempotency-key:`, 64+ char blobs, credential-named log fields, and the 500-character cap |
| `tests/ownership.test.mjs` | the real Worker run in-process (bundled + SQLite shim): one of every record type lands with a workspace and attribution, member deletes only own/assigned, viewer read-only, owner-only destructive actions |
| `tests/custom-fields.test.mjs` | definitions are owner/admin only and unique per entity; values validate against type/options/required; unknown keys are refused; `cf.<key>` list filters; another workspace neither sees the definition nor may use the key |
| `tests/pipelines.test.mjs` | the seeded default pipeline; a second pipeline with its own stages; deals isolated per pipeline and refused an unknown stage; weighted forecast follows stage probability; default/used pipelines and in-use stages refuse deletion; cross-workspace isolation; owner/admin only |
| `tests/forms.test.mjs` | form creation with a slug and default fields, the embeddable `/f/:slug` page; a public submission creates a contact, a deal and a submission row; honeypot writes nothing; missing fields 400; 20/min per IP → 429; inactive form 404; cross-workspace isolation; unique slug |
| `tests/import-export.test.mjs` | preview reads the header, guesses the mapping and shows ten rows without writing; a 100-row commit; invalid rows skipped with row numbers; empty/headerless CSV rejected; export contains only the caller's rows; viewer refused |
| `tests/merge.test.mjs` | email and name clusters, a non-duplicate stays out; merge moves deals/activities/tasks/files, fills blanks, keeps primary values, deletes secondaries and clears the cluster; company merge moves contacts; invalid and cross-workspace merges refused; members may only merge records they created |
| `tests/forecast.test.mjs` | the weighted forecast reconciles with the deal list (value × stage probability), committed is won value in the window, buckets sum to the total; goals carry an actual, retarget instead of duplicating, and are settings-level/tenant-scoped |
| `tests/audit.test.mjs` | create/update/delete each write a row with actor and target, a member change is logged, actor/action filters, member and viewer refused, tenant isolation |
| `tests/share-links.test.mjs` | a deal link returns a redacted payload (no email, phone or internal note), the standalone HTML page renders, revoked and expired links 404, company links list names only, bad tokens/foreign records refused, tokens are never listed |
| `tests/webhooks.test.mjs` | non-https, private, loopback, CGNAT, benchmark, short/hex/octal address forms, IPv6 (`::1`, `fc00::/7`), `.internal` metadata hostnames and credential-bearing URLs refused; a signature verifies as HMAC-SHA256 of the body; retries back off and stop after four attempts; the test ping is delivered; owner/admin and tenant scoping |
| `tests/ai.test.mjs` | no binding → 503 and `ai.available: false`; with a binding the draft returns text, only the caller's record is in the prompt, bad input/unknown records spend nothing, and the daily cap returns 429 `plan_limit` without exceeding 50 |
| `tests/limits.test.mjs` | the 10,001st record, 6th member, 6th webhook and a >2,000-row import are refused with `plan_limit` and the used/limit numbers; a refused invitation accept stays pending; the AI cap answers 429; the degraded flag turns AI into `503 service_busy` with `Retry-After` while `GET /contacts` still works; `/usage` reports the meters and a second workspace has its own |
| `tests/automation.test.mjs` | template rendering and HTML escaping, `mailto` fallback without a key, settings-only template/sequence CRUD; a cadence runs a task step and an email step, advances, completes, and a re-run of the same cron is a no-op; a reply or a closed deal stops the enrollment; the rotting job flags + notifies once, the filter and reset work; an `@mention` produces a notification visible in the next poll and can be marked read; cross-workspace isolation; an unknown cron string does nothing |
| `tests/assignees.test.mjs` | assignee on create/patch, `invalid_assignee`, `assignee=mine\|unassigned\|<id>` on contacts/deals/tasks, bulk assign (and the 200 cap), `cross_workspace_link`, member edits limited to own/assigned, `/members` (active only, emails hidden from members) |

Each file creates its own records with a unique marker and deletes them in `after()`. `tests/support.mjs` holds the request helpers; the suite never touches the network outside `CRM_URL`.

CI (`.github/workflows/ci.yml`) runs install → typecheck → build → `npm test` → `npm run audit` on every push to `main` and on pull requests.

---

## 13. Known notes and gotchas

- **Windows path fix in `scripts/postbuild.mjs`.** The dist URL is resolved with `fileURLToPath(new URL('../dist', import.meta.url))`. Using `.pathname` instead yields `/D:/…`, which Node resolves to `D:\D:\…` and crashes the cleanup step with `ENOENT` after a successful compile. Already fixed here.
- **Bun on Windows.** The npm-published Bun binary may refuse to run on some Windows builds; `npm install --no-package-lock` keeps `bun.lock` untouched and everything except `bun test` works.
- **Blocked install scripts.** npm 12 may skip `workerd`/`esbuild` postinstalls unless approved (`npm install-scripts approve <pkg>`). The platform binaries ship as optional dependencies, so dev/build still work; approve them if Miniflare fails to start.
- **Chunk size warning.** The main client bundle is ~583 kB (gzip ~181 kB); Vite warns above 500 kB. Cosmetic — split routes with dynamic `import()` if it matters.
- **Vite `preview` has no API.** It serves the built SPA only; use `dev` (Miniflare) or a deployed Worker to exercise the API.
- **Schema changes.** Add a new `migrations/000N_name.sql`, run `npm run migrate`, and bump `SCHEMA_VERSION` in `src/worker/db.ts` to the same number. Never edit an applied migration — `0001` is `IF NOT EXISTS` throughout and will not fix drift.
- **Single workspace.** There is no team, sharing, account or invitation model — all records belong to one `owner_sub`.

---

## 14. Observability

- **Request ids.** Every request gets an id (a well-formed `X-Request-Id` from a proxy is reused, otherwise a UUID) and returns it as `X-Request-Id`, including asset and error responses. Logs, client error reports and bug reports share that id.
- **Logs.** One JSON object per line on stdout: `{ level, event, ts, requestId, instanceId, appVersion, method, path, status, durationMs, userId?, rateLimited? }`. `event` is `request`, `client_error` or `error_report`. Query strings and request bodies are never logged.
- **Redaction.** `redact()` in `src/shared/observability.ts` strips emails (`[email]`), bearer/basic credentials, `token=`/`secret=`/`password=`/`idempotency-key=` values, 64+ character opaque blobs, and caps every value.
- **Health.** `GET /api/health` (public, `no-store`) returns `ok`, `status` (`ok` / `degraded` / `setup_required`), `appVersion`, `instanceId`, `schemaVersion`, `appliedSchemaVersion`, `checkedAt` and per-binding `checks`. It reads schema metadata and `head`s a non-existent R2 key — no customer rows, counts or ids.
- **Error reporting.** `ErrorReportingAdapter` (shared) is the provider seam. The Worker logs a structured line and optionally POSTs to `ERROR_REPORT_WEBHOOK`; the browser installs `error`/`unhandledrejection` handlers that post to `/api/client-errors` (deduplicated, max 5 per session, never throws).
- **Version.** `__APP_VERSION__` is injected at build time from `package.json` by `vite.config.ts`.
- **Checking.** `node scripts/dev/observability-check.mjs`; details in `docs/observability.md`.
