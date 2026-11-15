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
| **Settings** | Rename workspace, connection status for database/storage, restore sample data, or delete all workspace data. |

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
| Tests | `bun:test` against the request guard (`tests/auth.test.ts`) |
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

The Worker attaches the workspace owner (`local-user`, "Alex Morgan") to every request, so the app opens directly into the UI and seeds a sample workspace on first load. There is no sign-in screen and no session to manage.

### Scripts

| Command | Description |
| --- | --- |
| `dev` | `vite --host 0.0.0.0` — SPA + Worker + local D1/R2 on port 5173 |
| `build` | `vite build` (emits `dist/client` and `dist/crm/index.js`), then `scripts/postbuild.mjs` strips hidden files and `*.map` from `dist/` |
| `migrate` | `node scripts/migrate.mjs` — applies pending `migrations/*.sql` to the local D1 |
| `migrate:remote` | same runner against the deployed D1 (needs wrangler auth) |
| `preview` | `vite preview` (static assets only; no Worker) |
| `typecheck` | `tsc --noEmit` |
| `test` | `bun test tests` |

> `tests/auth.test.ts` imports from `bun:test`, so the test script needs Bun. Typecheck and build run fine on Node.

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
   └─ /api/* sub-app: requireUser → requireDb → route
        requireUser: attach LOCAL_USER + refuse cross-origin mutations
        requireDb:   503 when DB is missing, ensureSchema() once per isolate
   ├─ D1  (env.DB)      SQL, rows scoped by owner_sub
   └─ R2  (env.FILES)   objects under <owner_sub>/<uuid>
   │
   └─ fallback: env.ASSETS.fetch(request)  → SPA (single-page-application routing)
```

- **One deployment unit.** `wrangler.jsonc` sets `run_worker_first: true`, so `/api/*` hits the Worker and everything else falls through to static assets. The `notFound` handler does the same for unknown paths, which gives client-side routes their SPA fallback.
- **Versioned migrations.** `migrations/*.sql` own the schema, applied with `npm run migrate` (local) or `npm run migrate:remote` and recorded in `schema_migrations`. The Worker performs no DDL: `requireDb` compares the applied version with `SCHEMA_VERSION`, memoised per isolate in a `WeakMap`, and answers `503 migration_required` when the database is behind. Never edit an applied migration; add the next number.
- **Bindings are optional by design.** `Env.DB` and `Env.FILES` are optional in types; a missing DB returns `503 database_missing`, a missing bucket a `503 storage_missing` for file routes, and the UI shows the setup screen instead of crashing.

---

## 6. Data model

All workspace-owned tables carry `owner_sub` (the legacy workspace owner id) and every query currently filters on it. Ids are UUIDs (`crypto.randomUUID()`); timestamps are epoch milliseconds except `close_date` (ISO `YYYY-MM-DD`).

**In transition.** Migrations 0006–0007 (Master Prompt 2, Step 2) add the multi-user shape *alongside* the current one, and Step 3 makes a fresh install provision its `users`, `workspace_records` and `memberships` rows before the first query: `users`, `workspace_records`, `memberships`, `invitations`, `audit_events`, plus `workspace_id`, `assignee_id`, `created_by`/`updated_by` (records), `actor_id` (activities) and `uploaded_by` (files), all backfilled from `owner_sub`. The running code still writes `owner_sub` only, so a record created by the current build has `workspace_id = NULL`; `node scripts/verify-workspace-migration.mjs backfill` repairs that, and Steps 3–4 make the Worker write the column directly. `owner_sub` and the legacy `workspaces` table are dropped by Migration C (0008), which ships only after the verification script passes on a verified release.

### Multi-user tables (0006–0007)
| Table | Purpose |
| --- | --- |
| `users` | Identity-provider subject, email, name, picture, `status` (`active`/`deactivated`) |
| `workspace_records` | Workspace as tenancy key: `id`, `name`, `demo_mode`, `record_visibility`, `seeded_at`, `legacy_owner_sub` (renamed to `workspaces` in Migration C) |
| `memberships` | `(workspace_id, user_id)` PK with `role` (`owner`/`admin`/`member`/`viewer`) and `status` |
| `invitations` | Single-use hashed token, role, expiry, status, inviter/acceptant |
| `audit_events` | Actor, action, target, JSON metadata, timestamp — admin-only viewer |

Design, permission matrix and migration/rollback plan: `docs/multiuser-design.md`.

### `workspaces`
| Column | Type | Notes |
| --- | --- | --- |
| `owner_sub` | TEXT PK | |
| `name` | TEXT | Editable in Settings |
| `seeded_at` | INTEGER | When sample data was inserted |
| `created_at` | INTEGER | |

### `companies`
`id` PK, `owner_sub`, `name`, `domain`, `industry`, `size`, `location`, `hue` (derived from name, used for the colour mark), `created_at`, `updated_at`.
Indexes: `(owner_sub, name)`.

### `contacts`
`id` PK, `owner_sub`, `company_id`, `first_name`, `last_name`, `email`, `phone`, `title`, `status` (`lead | active | customer | churned`), `avatar_key` (R2 key), `hue`, `last_activity_at`, `created_at`, `updated_at`.
Indexes: `(owner_sub, last_activity_at DESC)`, `(owner_sub, company_id)`.

### `deals`
`id` PK, `owner_sub`, `title`, `company_id`, `contact_id`, `value` (integer, whole currency units), `stage` (`lead | qualified | proposal | negotiation | won | lost`), `position` (REAL, orders cards within a stage), `close_date`, `created_at`, `updated_at`.
Index: `(owner_sub, stage, position)`.

### `activities`
`id` PK, `owner_sub`, `kind` (`note | call | email | meeting | stage | file | created`), `body`, `contact_id`, `deal_id`, `company_id`, `created_at`.
Indexes on `(owner_sub, created_at DESC)`, `(owner_sub, contact_id, created_at DESC)`, `(owner_sub, deal_id, created_at DESC)`.

### `tasks`
`id` PK, `owner_sub`, `title`, `due_at`, `done_at` (NULL = open), `contact_id`, `deal_id`, `created_at`.

### `files`
`id` PK, `owner_sub`, `key` (R2 object key), `name`, `size`, `mime`, `contact_id`, `deal_id`, `company_id`, `created_at`.

**Relationships and deletes:** no foreign keys are declared. Deleting a contact nulls `tasks.contact_id` / `deals.contact_id` and deletes its activities and file rows (plus R2 objects). Deleting a company nulls references on contacts, deals and activities. Deleting a deal does the same for its activities and files.

---

## 7. API reference

Base path `/api`. All responses are JSON unless a file is streamed. Every `/api/*` response carries `Cache-Control: private, no-store`.

### Public

| Method | Path | Response |
| --- | --- | --- |
| `GET` | `/api/health` | `{ ok, status, appVersion, instanceId, schemaVersion, appliedSchemaVersion, checkedAt, checks }` — no customer data (see §14) |

### Workspace routes (`requireUser` → `requireDb` → `requireWorkspace` → `rateLimit`)

Identity comes from one provider (`src/worker/identity.ts`); the workspace comes from the membership table (`src/worker/tenancy.ts`). A fresh install creates its `users`, `workspace_records` and `memberships` rows — and seeds sample data — on the first request, and every write carries `workspace_id`. Client-supplied workspace ids (`X-Workspace-Id`, query strings) are ignored.

| Method | Path | Notes |
| --- | --- | --- |
| `GET` | `/api/me` | `{ user, workspace: { id, name, role, seededAt }, capabilities }`; the workspace already exists by the time this runs |
| `GET` | `/api/members` | Active members `{ id, name, role, isYou, email? }` — powers assignee pickers and attribution; `email` only for owner/admin |
| `PATCH` | `/api/workspace` | `{ name }` (≤ 60 chars) |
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
| `403` | `forbidden`, `access_revoked` | Mutation from a foreign/absent Origin, or a deactivated account/membership |
| `404` | `not_found` | Record not found (or not owned by this workspace) |
| `409` | `stale_write`, `neighbour_moved`, `invalid_neighbour`, `idempotency_conflict`, `conflict` | Concurrent edit lost the race; the body carries the current record where useful |
| `413` | `payload_too_large` | Upload over the size limit |
| `500` | `internal_error` | Generic message only — no SQL, stack traces or record data |
| `503` | `database_missing`, `storage_missing`, `migration_required` | Setup/migration problem; the app renders the setup screen |

**Assignment UI.** Contact, company and deal detail views and the deal drawer show an assignee picker, an `Assigned to … · Added by … · Updated by …` line, and activity timelines name the actor. Contacts and the deals list have row checkboxes with a bulk-assign bar that calls `/assign`. The pickers read `GET /api/members`.

**Assignment and attribution.** Companies, contacts, deals and tasks carry `assignee_id`, `created_by` and `updated_by` (activities: `actor_id`; files: `uploaded_by`), and every record response includes them. `assigneeId` is accepted on create/update for those four record types and must be an active member of the workspace (`400 invalid_assignee`). Lists accept `assignee=mine|unassigned|<userId>`. `POST /api/contacts/assign` and `POST /api/deals/assign` take `{ ids: string[], assigneeId: string | null }` (1–200 ids) and update only rows in the caller's workspace; a member may only reassign records they created or are assigned to. Links between records are checked against the workspace (`400 cross_workspace_link`).

**Permissions.** `src/worker/permissions.ts` holds the role matrix from `docs/multiuser-design.md` §5 and is mounted as `requirePermission` in front of every API route: the HTTP method picks the action (GET/HEAD view, POST create, PATCH/PUT update, DELETE delete) and the resolved workspace's role decides. Members may update and delete only records they created or are assigned to (`forbidRecord` in each delete handler, reading `created_by`/`actor_id`/`uploaded_by` and `assignee_id`); viewers are read-only; `POST /api/workspace/reset` and `DELETE /api/workspace/data` additionally require `destructive`, i.e. the owner.

**Validation** lives in `src/shared/schemas.ts` and is used by the Worker and the forms. Only whitelisted fields are read, so `owner_sub`, ids, timestamps and `version` cannot be mass-assigned.

**Idempotency.** `POST /api/contacts`, `/companies`, `/deals`, `/tasks` and `/activities` accept an `Idempotency-Key` header (8–128 chars, `A-Za-z0-9._:-`). A replay returns the original status and body with `Idempotency-Replayed: true`; a duplicate that arrives while the first is still running gets `409 idempotency_conflict`. Keys are scoped per owner and expire after 24 h.

---

## 8. Security model

There is no authentication. `requireUser` attaches `LOCAL_USER` (`sub: 'local-user'`) to every request, and that id is the only tenancy boundary.

Rules enforced in code:

- **Ownership.** Every statement filters `owner_sub = c.get('user').sub`; ids used in queries come from that user, never from the client.
- **Same-origin mutations.** `requireUser` rejects non-GET/HEAD requests when the `Origin` header is missing or does not match the request origin → `403`.
- **Private caching.** `privateJson()` and the `requireUser` middleware set `Cache-Control: private, no-store`; file responses do the same (`avatars: private, max-age=300`).
- **Files addressed by row id.** R2 keys are `<owner_sub>/<uuid>` (avatars `<owner_sub>/avatars/<contactId>/<uuid>`), and a download first looks up the D1 row — a key is never accepted from the client. Responses set `X-Content-Type-Options: nosniff` and a sanitised `Content-Disposition` filename.
- **Input hygiene.** `src/shared/schemas.ts` validates every write (types, lengths, enums, dates) and is shared with the forms; over-long input is rejected, never silently cut; search terms strip `%` and `_`; all SQL is parameterised; only whitelisted fields are readable, so `owner_sub`, ids, timestamps and `version` cannot be mass-assigned.
- **Security headers.** Every response (HTML, JS, JSON, downloads) carries CSP (`default-src 'self'`, `script-src 'self'` in production, `object-src 'none'`, `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, COOP/CORP `same-origin`, and HSTS over HTTPS. No CORS headers are emitted and the app sets no cookies.
- **Rate limiting.** D1 fixed-window counters (`rate_limits`): mutate 300/min, search 120/min, `/api/overview` 60/min, uploads 30/min. Over the limit → `429 rate_limited` with `Retry-After`, `X-RateLimit-Limit/Remaining/Reset`.
- **Uploads.** The stored MIME is sniffed from the bytes (PNG/JPEG/GIF/WebP/PDF/ZIP/text/CSV); a declared image whose bytes are not an image is refused; only raster images render `inline`, everything else is `attachment`; keys are server-generated `<owner>/<uuid>`. Malware is not scanned — decision and residual risk in `docs/decisions.md` (D-009) and `docs/threat-model.md`.
- **Error handling.** `app.onError` logs and returns `{ error: 'internal_error', message: 'Something went wrong.' }`; no stack traces or SQL reach the client.
- **Vulnerability scan.** `npm run audit` queries OSV for every installed version and fails on HIGH/CRITICAL; `.github/workflows/security.yml` runs typecheck, build and the scan on push/PR.
- **Runbooks.** `docs/threat-model.md` (T1–T15 with residual risk) and `docs/incident-response.md` (compromise, deletion, failed migration, outage, abuse, backups).

Because anyone who can reach the deployment shares the workspace, treat it as an internal tool. Add real authentication (and keep the `owner_sub` filtering) before exposing it publicly.

---

## 9. Frontend notes

- **Gate.** `App.tsx`'s `Gate` resolves `/api/me` first: loading → spinner, error/`503` → `SetupNeeded`, success → routed app inside `Shell`.
- **Routes.** `/`, `/contacts`, `/contacts/:id`, `/companies`, `/companies/:id`, `/deals`, `/tasks`, `/settings`; unknown paths redirect to `/`. The selected deal is a `?deal=<id>` search param so the drawer is shareable.
- **Server state.** All data comes from `src/app/lib/api.ts`. `api<T>()` prefixes `/api`, sends same-origin credentials, and throws `ApiError` with status/message/code. Mutations run through `useApiMutation(run, invalidates)` which invalidates the listed query keys on success.
- **Design tokens.** `src/styles.css` defines the palette, radii, shadows and Inter as `@theme` tokens (`bg`, `surface`, `line`, `fg`, `muted`, `accent`, `success`, `warning`, `danger`, `info`). A global rule applies `corner-shape: squircle`; add `round` for true circles.
- **Primitives.** `components/ui.tsx` holds Button, Input/Field, Badge, Avatar, CompanyMark, Dialog, Drawer, Menu, Toast, Spinner, Skeleton, EmptyState, PageHeader, ConfirmDialog. Reuse them rather than styling ad hoc.
- **Code splitting.** Every route in `src/app/pages` is a `React.lazy` import behind one `<Suspense>` in `App.tsx`; the shell and `ui.tsx` stay eager. Entry chunk ~474 kB, route chunks 3–61 kB (see report 10). Shared helpers go in `src/app/lib`, never in a page, or the split collapses.
- **Query states.** Every page and every overview widget renders loading (`Skeleton`/`Spinner`), empty (`EmptyState`, `compact` inside cards) and failure (`ErrorState`) states. `ErrorState` maps 401/403 to “No access”, 404 to a not-found title, anything else to a retryable “Couldn't load this” with a `Try again` button wired to `refetch`. No page may return `null` while a query is pending or failed.
- **Keyboard.** `Ctrl/⌘ + K` opens the command palette from anywhere in the shell.

---

## 10. Configuration

### `wrangler.jsonc`

- `main`: `src/worker/index.ts`, `compatibility_date`: `2026-09-29`
- `assets`: binding `ASSETS`, `not_found_handling: single-page-application`, `run_worker_first: true`
- `d1_databases`: binding `DB`, database name `crm` — the committed `database_id` is a placeholder
- `r2_buckets`: binding `FILES`, bucket `crm-files`
- `observability`: enabled

To point the app at real resources:

```sh
wrangler d1 create crm            # copy the returned id into wrangler.jsonc
wrangler r2 bucket create crm-files
```

No environment variables are required. Local dev uses Miniflare's on-disk state under `.wrangler/`.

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
npm test          # 82 tests: starts the Worker dev server on :5299, runs node:test
npm run test:unit # migrations only, no server
```

`scripts/test.mjs` applies migrations, boots `vite` on `127.0.0.1:5299`, runs `node --test` serially against that live Worker, then tears the server down and forwards the exit code. `bun test` is gone: Bun is only a package installer here and its test runner does not work on Windows.

| File | Covers |
| --- | --- |
| `tests/auth.test.mjs` | one owner per workspace, `private, no-store`, same-origin mutations (`403` for missing/foreign/`null` origin), public health, `404 not_found`, security headers, no CORS grant |
| `tests/crud.test.mjs` | create → read → list → update → delete for companies, contacts, deals, tasks and activities; idempotent deletes |
| `tests/relationships.test.mjs` | contact delete unlinks deals/tasks; company delete unlinks contacts/deals; task survives a deal delete |
| `tests/uploads.test.mjs` | magic-byte typing, mislabelled image refusal, attachment disposition, 10 MB cap, avatar replacement, delete |
| `tests/validation.test.mjs` | required fields, length caps, email/enum/date parsing, number bounds, mass-assignment, idempotency replay |
| `tests/pagination.test.mjs` | window + total, `pageSize` cap, negative page, empty page, sorting, filters, board slices, cursors |
| `tests/ordering.test.mjs` | server-owned positions, stale `409`, invalid neighbour, cross-stage moves, concurrent moves, gap rebalancing |
| `tests/migration.test.mjs` | unique versions, fresh-database apply, idempotent re-run, seeded rows survive |
| `tests/migration-legacy.test.mjs` | seeds a pre-migration (`owner_sub`) database, snapshots it, applies 0006/0007, runs the verifier (must pass), then forces a NULL `workspace_id` and expects it to fail |
| `tests/tenancy.test.mjs` | provisioning creates user + workspace + owner membership, the seed path leaves no row unowned, provisioning is idempotent, upgraded workspaces are adopted without reseeding, deactivated users are refused |
| `tests/workspace.test.mjs` | `/me` reports the resolved workspace and role; `X-Workspace-Id` and query hints cannot change scope |
| `tests/permissions.test.mjs` | the full 4 × 10 role/action matrix, ownership rules, `uploaded_by`/`actor_id` ownership, `assigned` visibility |
| `tests/ownership.test.mjs` | the real Worker run in-process (bundled + SQLite shim): one of every record type lands with a workspace and attribution, member deletes only own/assigned, viewer read-only, owner-only destructive actions |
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
