# Decision log (history)

The older entries, kept as written. The five that explain the current shape are
at the top of [decisions.md](decisions.md); this file is the full record.

## D1–D10 at a glance

The ten decisions the current shape rests on, one line of rationale each. The
ADR below each row carries the options, the measurements and the consequences.

| # | Decision | Why, in one line | ADR |
| --- | --- | --- | --- |
| D1 | Schema is versioned SQL migrations; the Worker only checks the version | Deploying code before migrating fails loudly (`503 migration_required`) instead of 500-ing on a missing table | [D-001](#d-001--versioned-sql-migrations-instead-of-request-time-schema-creation) |
| D2 | The migration runner shells out to `wrangler d1 execute` | Local and production run identical SQL through identical tooling, with no new dependency | [D-002](#d-002--runner-shells-out-to-wrangler-rather-than-talking-to-d1-directly) |
| D3 | Referential integrity is application-level, not foreign keys | SQLite cannot add a constraint without rebuilding every table, and R2 cleanup is unreachable from SQL anyway | [D-003](#d-003--referential-integrity-application-level-cascades-not-foreign-keys) |
| D4 | Five indexes, each tied to a measured query plan | An index taxes every write; only add the ones that changed a plan and a time | [D-004](#d-004--index-set-chosen-from-measured-query-plans) |
| D5 | One pagination contract (`items/total/page/pageSize/hasMore`) plus a per-stage Kanban window | A global page empties Kanban columns unpredictably; six requests per load is worse | [D-005](#d-005--pagination-contract-and-per-stage-kanban-loading) |
| D6 | The client sends neighbours and a version; the server computes the position | Two drags landing on the same midpoint is the bug; one UPDATE makes the read and write atomic | [D-006](#d-006--safe-kanban-ordering) |
| D7 | Shared hand-written parsers, one error envelope, claim-first idempotency | One rule for app and API, no runtime dependency, and a retry cannot create a second record | [D-007](#d-007--shared-schemas-error-envelope-and-idempotency) |
| D8 | Fixed-window rate limits in D1 | One atomic statement, works locally and remotely, no new binding, no KV race | [D-008](#d-008--rate-limiting-on-d1-counters) |
| D9 | Trust sniffed bytes, not the browser; no inline HTML/SVG; no malware scan | Raster-only plus attachment disposition is the cheap correct call; scanning has no place to run on Workers-only | [D-009](#d-009--upload-trust-headers-and-malware-position) |
| D10 | JSON log lines, request ids, an error-report seam | Zero dependencies, works locally, and any provider can be added by writing one adapter | [D-010](#d-010--structured-logs-request-ids-and-an-error-reporting-seam) |

Decisions that followed the multi-tenant move: **D-013** workspace as the tenancy
key with staged migrations, **D-014** product inputs (OIDC identity, member
deletes, copied invitations, one workspace per user), **D-015** identity seam and
workspace resolution, **D-016** permissions in one module, **D-017** assignees and
attribution, **D-018** one bulk-assign helper, **D-019** memory-first counters. The
platform control plane, soft delete and the saved-segment tables follow the same
rules: append-only migrations, aggregate-only SQL for `/api/platform`, and
`workspace_id` from the session.

## D-001 — Versioned SQL migrations instead of request-time schema creation

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 2

**Decision.** The schema is owned by `migrations/*.sql`, numbered from `0001_baseline.sql`, applied by `scripts/migrate.mjs` and recorded in a `schema_migrations` table. The Worker no longer creates or alters tables; it only verifies that the applied version is at least `SCHEMA_VERSION` (`src/worker/db.ts`) and returns `503 migration_required` otherwise.

**Options.**

1. Keep `ensureSchema()` (batched `CREATE TABLE IF NOT EXISTS` on first request per isolate). Zero tooling, but it cannot add columns or indexes to existing tables, has no ordering, no record of what ran, no rollback story, and executes DDL on a user request.
2. Versioned SQL files + a runner over `wrangler d1 execute` (chosen). Works with the existing wrangler dependency, no new packages, same path for local Miniflare and deployed D1, and each file is reviewable SQL.
3. A migration library (Drizzle/Prisma/kysely). Adds a dependency, a schema DSL and a build step; rejected because the project has no ORM and the SQL surface is small.

**Consequences.**

- Deploying code without migrating returns 503 with a clear message instead of "no such table" 500s.
- Local development needs one extra step (`npm run migrate`); the failure mode is explicit and self-correcting.
- `SCHEMA_VERSION` in code and the newest migration must be bumped together; there is no automated check yet (candidate for CI).
- Existing databases are safe: every statement in `0001_baseline.sql` is `IF NOT EXISTS`, and the runner records it as applied.

## D-002 — Runner shells out to `wrangler` rather than talking to D1 directly

**Date:** 2026-11-14 · **Status:** accepted

**Reason.** `wrangler d1 execute` is the supported path for both local (`--local`, Miniflare state) and remote D1, so local and production migrations run identical SQL through identical tooling. It also keeps the runner dependency-free (Node built-ins only). Trade-off: it needs `wrangler` installed and (for `--remote`) an authenticated account, and it shells a command string, so arguments are quoted.

## D-003 — Referential integrity: application-level cascades, not foreign keys

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 3

**Decision.** Keep the delete semantics in the route handlers and verify them with `scripts/dev/orphan-check.sql`. Do not add SQL foreign keys.

**Options.**

1. **Add `FOREIGN KEY` constraints with `ON DELETE` actions.** Rejected for three reasons: (a) SQLite cannot `ALTER TABLE … ADD CONSTRAINT`, so every table (7 tables, 300k+ rows in the measurement fixture) would need a full rebuild migration with copy-and-swap; (b) the required actions are already mixed — contact delete nulls deal/task links but *deletes* activities and files, deal delete nulls task links but deletes activities/files — expressible, but subtle; (c) files also require deleting R2 objects, which no SQL constraint can do, so the application path is unavoidable regardless.
2. **Application-level cascades + detection queries** (chosen). The routes already implement the cascades in single `db.batch()` calls, so behaviour stays identical with no data migration. `scripts/dev/orphan-check.sql` makes integrity observable and can run locally or against a deployed database.

**Consequences.**

- Integrity depends on every future code path doing the right thing; the orphan check is the safety net and should run in CI and before/after releases.
- The check already catches a real gap: **B-05** — deleting a company leaves `files` rows (and their R2 objects) pointing at the removed company. Detected, not yet fixed.
- If FKs are ever wanted, they must arrive with a table-rebuild migration and R2-aware cleanup anyway; this decision does not block that.

## D-004 — Index set chosen from measured query plans

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 3

**Decision.** Add exactly five indexes in `0002_query_plan_indexes.sql`, each tied to a query whose plan was measured at 10k/50k/20k/50k/200k rows: contacts name order, deals by company, tasks by the list's expression ordering, contacts by `created_at`, and deals by stage + close date (covering `value`).

**Options.**

1. Add an index for every slow-looking query (companies list, tasks list, all overview aggregates, search sorts). Rejected: each index taxes every insert/update, and several would not change a plan at all.
2. Add only indexes that change a measured plan and improve a measured time (chosen). 9 of the 22 measured queries improved, 2 target queries did not (Q18 planner choice, Q12 `LIKE`).
3. No indexes; rewrite queries only. Rejected: sorting 50k rows in JS/SQL still requires either an index or pagination work that belongs to Step 4.

**Consequences.**

- Write cost on `contacts`, `deals`, `tasks` is higher; not measured under write load yet.
- `deals(owner_sub, company_id, stage, value)` is deliberately wide: it makes the companies-list subqueries covering, which took Q6 from 1023 ms to 2 ms.
- The tasks index uses expressions (`done_at IS NOT NULL`, `due_at IS NULL`); it must be re-validated if the list's `ORDER BY` changes, and it is why Q9 can be fast without touching the query.
- Rejected on evidence: a partial task-order index (never chosen by the planner), `deals(owner_sub, updated_at)` (5 ms sort, `LIKE` still scans), and FTS5 pending a D1 feasibility test.
- Q18 remains at ~260 ms and needs a query change, not another index.

## D-005 — Pagination contract and per-stage Kanban loading

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 4

**Decision.** One shared contract for every list: `{ items, total, page, pageSize, hasMore }` produced by `src/shared/pagination.ts`, with `MAX_PAGE_SIZE = 100` enforced server-side. The deal board drops the 500-row cap in favour of a per-stage window (`perStage`, default 60) plus cursor pages per column.

**Options for the board.**

1. Keep one flat `GET /deals?limit=N` and paginate the list globally. Rejected: a Kanban needs cards from all six stages at once; a global page mixes stages and empties columns unpredictably.
2. Six parallel `GET /deals?stage=X` calls on load. Rejected: six round trips for the first paint and six independent loading states.
3. One query with `ROW_NUMBER() OVER (PARTITION BY stage ORDER BY position, id)` filtered to `rn <= perStage`, plus a per-stage cursor endpoint for "show more" (chosen). One round trip, bounded work, no silent truncation, and `hasMore` tells the UI which columns can load more.

**Cursor design.** The cursor is `<position>|<id>` and the page uses `(position, id) > (?, ?)`, so it is keyset pagination: stable under inserts, no `OFFSET` scan, and no duplicate/skipped rows while dragging. Ordering inside a stage is `position ASC, id ASC`; the old `updated_at DESC` tiebreak was dropped so the order is deterministic and cursor-compatible.

**Consequences.**
- "Show more" per column resets whenever a mutation invalidates the board (drag, create, delete), so the visible slice stays consistent with the server.
- List view paginates by `updated_at DESC` independently of the board slice.
- `total` is returned for page/list endpoints; for the board only `hasMore` per stage is returned (a full per-stage count would be a second aggregate per request).
- Board header totals describe **loaded** cards, and the UI says "loaded" rather than implying a full total.

## D-006 — Safe Kanban ordering

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 5

**Decision.** The client never sends a position. A move is `{ stage, afterId, beforeId, version }`: the server resolves the two neighbours, computes the position between them inside the `UPDATE` statement, and bumps `deals.version`. A `version` mismatch, a missing neighbour or a neighbour in another stage returns `409` with the current deal; nothing is written.

**Options considered.**

1. Client computes the midpoint (what Step 4 shipped). Rejected: two clients appending after the same card both pick `anchor + 1024` and the ordering depends on a tiebreak nobody controls.
2. Recompute the whole stage on every move (dense integers). Rejected: writes N rows per drag, and concurrent drags still overwrite each other's numbering.
3. Sparse `REAL` positions with midpoint insertion, computed server-side and rebalanced only when the gap gets tight (chosen). Cheap, stable in normal use, and the expensive path is rare.

**Why the position is computed inside the UPDATE.** Reading the neighbours and then writing in a second statement is a race: both requests read the same `anchor + 1024` and write the same value. `MOVE_POSITION_SQL` is a scalar subquery in the `SET` clause, so the neighbour read and the write are one statement and D1's serialized execution gives each move a distinct number. Measured: 8 simultaneous appends produced 8 unique, ordered positions.

**Rebalancing.** `rebalanceIfTight` runs after a move and renumbers the stage to 1024, 2048, … when two adjacent positions are closer than `MIN_GAP = 1e-3`. Tested by inserting 22 cards into the same shrinking gap: order stayed correct, positions stayed unique, and renumbering fired before the gap collapsed.

**Concurrency contract.** `version` protects the card being moved (two people dragging the same card: the second gets `409` and a refresh). It cannot protect a neighbour that someone else moved in the same instant; that case is caught by the neighbour lookup (`neighbour_moved`) or resolved by the tiebreak, and the client refetches on any `409`.

**Consequences.**
- `deals.version` is new (migration 0003, schema version 3). `mapDeal` exposes it and every board row carries it.
- The legacy absolute `position` in `PATCH` still works for the deal form and seed scripts, but the board only uses move mode.
- A rebalance rewrites positions for one stage, so `updated_at` does not change (only `position`) and cursor pagination keyset order stays valid because it is re-derived per request.
- `409` bodies include the fresh deal so the UI can merge instead of guessing; the board currently discards the optimistic preview and refetches.

## D-007 — Shared schemas, error envelope and idempotency

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 6

**Decision.** Request validation lives in `src/shared/schemas.ts` and is imported by both the Worker and the forms, so a rule cannot drift between client and server. Every failure returns `{ error: <stable code>, message, fields? }` through `fail()`. Retryable creates accept an `Idempotency-Key` and are backed by an `idempotency_keys` table.

**Options for validation.**

1. Add Zod (or Valibot) and share schemas. Clean API, but a new runtime dependency in the Worker bundle and a migration of every existing hand-written check.
2. Plain typed parsers with a small set of primitives (chosen). No dependency, no bundle growth, and the parsers stay readable — at the cost of writing the per-field logic by hand.
3. Validate only on the client. Rejected: the API is the trust boundary.

**Options for idempotency.**

1. Rely on unique business keys. Rejected: records have no natural unique key (two deals may share a title).
2. Store the response after the handler finishes. Rejected: two concurrent retries both execute before either row exists — the classic duplicate-create race.
3. Claim the key *before* running and fill in the response afterwards (chosen). The second request finds the claim and gets `409 idempotency_conflict` instead of creating a second record; verified with two simultaneous POSTs.

**Consequences.**
- `schema_migrations` version 4 owns one new table; nothing else changed shape.
- Keys are scoped per owner (`PRIMARY KEY (owner_sub, key)`) and pruned after 24 h on the next write; a cron/cleanup job is not needed for correctness.
- Over-long input is now rejected instead of silently truncated, which is the behaviour the audit flagged.
- A failed request releases its key, so a retry after a 500 is allowed; a successful replay never re-runs the handler.
- Field messages are prose in the route/parser, not a message catalogue — that is a later localisation task.

## D-008 — Rate limiting on D1 counters

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 7

**Decision.** Fixed-window counters in D1 (`rate_limits`) bumped with `INSERT … ON CONFLICT … RETURNING count`, applied by a Hono middleware to four buckets: mutate 300/min, search 120/min, overview 60/min, upload 30/min. Exhausted buckets return `429 rate_limited` with `Retry-After` and `X-RateLimit-*`.

**Options.**

1. Cloudflare Rate Limiting rules (edge). No code, but configured outside the repo, invisible to local dev, per-IP rather than per-owner, and unavailable on the free plan for granular paths.
2. Durable Object per bucket. Precise sliding window, but a new binding class per environment and the managed deployer does not support custom DO classes.
3. KV counters. Eventually consistent, so parallel requests can all read the old count and pass — the classic race.
4. D1 fixed window (chosen). One statement per request, atomic increment, already provisioned, works locally and remotely with no new binding.

**Consequences.**
- The window is fixed, not sliding: a burst at a window boundary can allow up to 2× the limit across two adjacent windows. Acceptable for abuse control, not for billing.
- Limits are keyed by owner, and this build has a single owner, so limits are effectively global. Per-client limiting needs identity (Prompt 2).
- One extra D1 write per limited request; expired windows are pruned opportunistically on the first request of a window.
- Sign-in has no bucket because there is no sign-in endpoint yet; add one with the auth work.

## D-009 — Upload trust, headers and malware position

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 7

**Decision.** Trust bytes, not the browser: `sniffMime()` reads the first 512 bytes and the sniffed type is what gets stored and served. Images (PNG/JPEG/GIF/WebP), PDF, ZIP (Office), plain text and CSV are accepted; everything else is `400`. A file declaring `image/*` whose bytes are not an image is refused. Only raster images may render `inline`; every other download is `Content-Disposition: attachment`, and all responses carry `nosniff`.

**Why not SVG?** SVG is an executable document (scripts, external references) and would need sanitising or a separate origin to serve safely. Raster-only is the cheap, correct call here.

**Malware scanning.** Not implemented. Options considered: (a) Cloudflare's malware scanning integrations — none available on this Workers-only deployment; (b) scan in a queue consumer with ClamAV — no queue, no container, and the managed deployer runs fetch handlers only; (c) refuse all non-image files — too restrictive for a CRM that needs PDFs and spreadsheets. **Chosen: accept the risk with mitigations** — magic-byte typing, 10 MB cap, attachment disposition, private bucket with server-generated keys, and a single-workspace deployment with known users. Revisit when files become shareable outside the workspace.

**Headers.** CSP `default-src 'self'`, `script-src 'self'` in production (`'unsafe-inline'` only for the Vite dev client), `style-src 'self' 'unsafe-inline'` (Tailwind runtime styles), `img-src 'self' data: blob:`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`; plus `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, COOP/CORP `same-origin`, and HSTS on HTTPS only. No CORS headers are emitted and no cookies are used.

**Consequences.**
- A legitimate `.docx` uploads as `application/zip`; the stored name still ends in `.docx`, so users see the right file, but the MIME is coarse.
- Text detection is a heuristic over the first 512 bytes; a binary file that happens to look like text is stored as `text/plain`. It is still never rendered inline.
- Changing allowed types means editing one list in `file-type.ts`; there is no per-workspace policy yet.

## D-010 — Structured logs, request ids and an error-reporting seam

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 8

**Decision.** One JSON object per line on stdout/stderr, written by a single `log()` helper. Every request carries an id (proxy-supplied when well-formed, otherwise a UUID), returned as `X-Request-Id` on every response including assets. `GET /api/health` reports app version, required and applied schema version, instance id and per-binding status. Client-side errors post to `/api/client-errors`; worker errors run through the same reporter. `ErrorReportingAdapter` is the swap-in seam for any provider.

**Options.**

1. Cloudflare Logpush / Workers Logs with a provider dashboard — no code, but it lives outside the repo, cannot be exercised locally, and does not carry request ids into client reports.
2. A hosted APM (Sentry et al.) wired directly into routes — good product, but a dependency and a vendor key before the app has accounts; the prompt asks for a provider-agnostic interface, not a provider.
3. Console JSON + a webhook adapter + the browser intake route (**chosen**). Zero dependencies, works locally and on Workers, and any provider can be added by writing one adapter.

**Consequences.**
- Logs are only as useful as the sink: Cloudflare retains them briefly, so shipping them to a provider is still the operator's job (`ERROR_REPORT_WEBHOOK`, Logpush).
- Redaction is regex-based and runs before emission; it removes emails, credentials and opaque blobs, but a secret in an unexpected shape could still pass. Nothing logs request bodies or file contents.
- The client intake is rate limited by the shared `mutate` bucket and stores nothing in D1 — reports are fire-and-forget, so there is no history beyond the log sink.
- A 5xx now emits two lines (`request` at error level and `error_report`); that duplication is deliberate so a provider that only ingests `error_report` still sees failures.
- Only `/api/*` requests produce a `request` line. Static assets and the HTML shell are skipped: they are served by the edge, are not interesting per request, and drowned the API traffic. Every response still carries `X-Request-Id`.

## D-011 — Route-level code splitting and one state component per query

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 9

**Decision.** Every page in `src/app/pages` is a `React.lazy` import behind a single `<Suspense>` in `App.tsx`; the shell, the gate and the UI primitives stay eager. Failed reads render `ErrorState`, which derives its message from the HTTP status (401/403 no access, 404 not found, otherwise retryable) and offers `refetch`. Loading uses the existing `Skeleton`/`Spinner`; empty uses `EmptyState` (with a `compact` variant for widgets).

**Options.**

1. Vendor splitting only (react, react-query in separate chunks) — smaller entry, but the deals board's dnd-kit and the forms still load on the overview.
2. A router with per-route loaders (TanStack Router) — better data/loading coupling, but a router migration is out of scope for this step.
3. Route-level `React.lazy` (**chosen**) — no new dependency, one line per route, and the entry chunk drops below the 500 kB warning threshold.

**Consequences.**
- Navigation now costs one chunk request per first visit to a route (cached afterwards by the browser and the asset layer). In dev these are separate module requests; in the build they are hashed chunks.
- A shared module imported by both a page and a component (like the activity icon map) collapses the split, so shared presentation helpers belong in `lib/`, not in a page.
- `ErrorState` is status-driven, not role-driven: no-permission rendering exists and is reachable only once accounts and roles arrive.
- Nothing retries automatically on error; the user gets an explicit button, which keeps a broken endpoint from spinning.
- Board columns that are genuinely empty say “No deals” instead of rendering a blank strip.

## D-012 — node:test against a live Worker, and one CI workflow

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 1, Step 10

**Decision.** The suite is `node:test` (Node 24, zero dependencies) run by `scripts/test.mjs`, which migrates the local D1 database, boots the real Worker through `vite` on port 5299, runs the files serially against `CRM_URL`, then kills the server tree and forwards the exit code. `.github/workflows/ci.yml` runs install, typecheck, build, `npm test` and `npm run audit`.

**Options.**

1. `bun test` (what `package.json` had). Bun is only an installer here and its test binary does not run on this Windows machine, so the suite could not be executed at all — the worst possible property for a test suite.
2. Vitest + `@cloudflare/vitest-pool-workers` — idiomatic for Workers and fast, but a new toolchain and its own config to debug for the same coverage the HTTP surface already gives.
3. `node:test` with a live server (**chosen**): no new dependencies, exercises the real Worker, D1 and R2 bindings (not mocks), and runs identically on Windows and Linux.

**Consequences.**
- Migration tests dominate the runtime (~55 s of ~97 s) because each `wrangler d1` call spawns a process; acceptable for a suite this size.
- Tests share one local database, so they must clean up after themselves and run serially (`--test-concurrency=1`). They use unique markers and `after()` hooks.
- The Worker's own real bindings are tested, so a broken binding or migration fails the suite — but a production-only difference (real Cloudflare edge, R2 consistency) is still out of reach.
- Dev-server CORS is disabled (`server.cors: false`) so the browser dev environment matches the Worker, which never emits `Access-Control-Allow-*`. That changed one header assertion from “true in prod, false in dev” into something testable.
- There is no coverage threshold and no browser/E2E layer; those belong to a later step.

## D-013 — Multi-user tenancy: workspace as the key, staged migrations, identity seam

**Date:** 2026-11-14 · **Status:** accepted (design) · **Prompt:** 2, Step 1

**Decision.** Deep design in `docs/multiuser-design.md`. In summary: a new `workspace_records` table (renamed to `workspaces` only in the final migration) becomes the tenancy key; `memberships(workspace_id, user_id, role, status)` is the only place a role comes from; identity enters through a single `IdentityProvider` seam so the app never reads a user id from a request; and the move away from `owner_sub` is three additive-then-destructive migrations gated by a verification script.

**Why not a single big migration?** The Worker and D1 deploy separately. A migration that drops `owner_sub` while the old Worker is still live takes the app down; additive steps (A, B) let the new code deploy before the old column disappears, and the destructive step (C) waits for a verified release.

**Why not rename `workspaces` in place?** The current table is keyed by `owner_sub` and the running Worker queries it. Creating `workspace_records` alongside it keeps both shapes valid during the transition.

**Why an identity seam rather than picking a provider now?** The provider is a product decision (hosted OIDC vs first-party accounts) with a billing/credentials dependency. The schema does not care which; the seam means Step 3 can be written once and the adapter swapped. Enforcement is not claimed until an adapter exists.

**Consequences.**
- Until Migration C, both `owner_sub` and `workspace_id` exist. A route that filters only the old column would still work and leak across workspaces, so a grep-level test forbids `owner_sub` in route files and the verification script fails on any NULL `workspace_id`.
- R2 keys change shape for new uploads (`<workspace_id>/…`) while old keys keep `owner_sub`; the `files` row remains the only lookup path, so nothing has to be renamed.
- Roles are enforced by one `permissions.ts` + `requirePermission` used by every route; the test matrix is generated from the same table as the design so drift fails the suite.
- `viewer` is behind a default-off flag; `assignee` and `created_by`/`updated_by` land with the same migration wave to avoid a second data backfill.

## D-014 — Multi-user product decisions (Step 2 inputs)

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 2, Steps 2–9

Four product questions were left open by the design and are now settled:

1. **Identity is hosted OIDC.** The Worker verifies the provider's token through one `IdentityProvider` adapter; no vendor secret, client id or session format leaks into the schema or routes. First-party accounts remain a drop-in alternative because the adapter returns `{ userId, email, name }` and nothing else.
2. **Members may delete only records they created or are assigned to.** Owners and admins may delete anything in the workspace. The rule lives in the permission module plus an ownership predicate on `UPDATE`/`DELETE`, so it holds for the API, not just the UI.
3. **Invitations are copied from the UI in v1.** No mail provider is required to ship; `EmailSender` is an interface with a console stub, and the single-use token is displayed once to the inviter.
4. **One workspace per user in v1.** `memberships` is many-to-many, but resolution takes the single active membership and ignores any client-supplied workspace id.

**Consequences.**
- Steps 3–4 can enforce roles without waiting on a mail vendor; only the OIDC adapter and its configuration are needed.
- Member deletes need the record's `created_by`/`assignee_id` in the same query as the delete, which is why `0007` backfills both before any enforcement ships.
- Invitation acceptance must work without email delivery, so the token is returned in the create response (once) and never logged.
- Adding multi-workspace later is a resolution change plus a UI switcher, not a schema change.

## D-015 — Identity seam and workspace resolution (Step 3)

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 2, Step 3

1. **Identity enters through one interface.** `IdentityProvider.resolve(request, env)` returns `{ userId, email, name, picture }` or `null`; `requireUser` turns `null` into `401 unauthenticated` and never falls back to a hard-coded user. v1 ships `loopbackIdentity` (the single seat) so behaviour is unchanged; the OIDC adapter returns the same shape.
2. **The workspace is resolved, never requested.** `requireWorkspace` reads active memberships for `identity.userId`, ignores `X-Workspace-Id` and query hints entirely, and exposes `{ id, name, role, seededAt }` on the context. More than one membership picks the newest (v1 is single-workspace).
3. **First use provisions.** No active membership → one transaction-like batch creates `users` (upsert), `workspace_records`, the legacy `workspaces` row and an `owner` membership, then seeds sample data. The workspace id is deterministic (`ws-` + hex of the user id), matching what migration 0006 produced, so provisioning and the upgrade agree and re-running is a no-op.
4. **Every write carries `workspace_id`** (plus `created_by`/`updated_by`, `actor_id`, `uploaded_by`) from the resolved workspace. This closes the window where rows created after the migration would have been unowned; `owner_sub` remains until Migration C.
5. **Deactivation is immediate.** A `users.status = 'deactivated'` row fails resolution with `403 access_revoked` before any route runs. Deactivated memberships are simply not selected.

**Consequences.** The loopback adapter keeps the current single-user product working while the OIDC adapter is written; the `Me` payload grows `workspace.id` and `workspace.role`; Step 4 can replace `owner_sub` predicates with `workspace_id` without another data migration.

## D-016 — Permissions are enforced in one module, not in the UI

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 2, Step 4

1. **One matrix, one middleware.** `src/worker/permissions.ts` transcribes the design's §5 matrix as `can(role, action)`; `requirePermission` is mounted once and derives the action from the HTTP method. Route handlers never re-implement role checks.
2. **Ownership narrows members, never owners/admin.** `can()` accepts `{ isSelf, isAssigned }` and returns the stricter answer only when ownership is supplied, so collection checks ("may this role delete at all?") and record checks ("may this person delete this row?") share one function. `ownershipOf` treats `created_by`, `uploaded_by` and `actor_id` as creation.
3. **Deletes answer 403, not 404, inside a workspace.** A member attempting someone else's record gets `403 forbidden` and the row is untouched; the record is not hidden from them (visibility is a read concern, Step 5).
4. **Destructive actions stay with the owner.** Reset/clear-data are gated by `destructive`, which only `owner` holds — an admin cannot wipe a workspace.
5. **Permissions are tested in-process.** `tests/support/worker.mjs` bundles the real Worker and runs it against a SQLite shim, so roles can be switched in the database and both the HTTP answer and the stored row are asserted. A pure matrix test covers all 40 role/action pairs.

**Consequences.** Adding a role or an action is a one-line matrix change plus its tests. Update: edits are gated the same way as deletes since Step 5 (`forbidRecord(c, 'update', row)` in every PATCH handler and the avatar upload). `assign`, `export`, `manage_members` and `manage_audit` are decided by the matrix but have no routes yet (Steps 5–7); until then they are only reachable through `can()`.

## D-017 — Assignees, attribution and cross-workspace links (Step 5)

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 2, Step 5

1. **Ownership is data, not a UI notion.** `assignee_id`, `created_by`, `updated_by` (plus `actor_id` on activities and `uploaded_by` on files) are written from the session, returned by every record endpoint, and are the same fields the permission module reads. `created_by` is never accepted from a payload.
2. **An assignee must be an active member.** Assignment goes through `isActiveMember` (membership `active` + user `active`); anything else is `400 invalid_assignee` with a field error, so an id from another workspace can never be assigned.
3. **Filters are a single helper.** `assignee=mine|unassigned|<userId>` becomes one SQL predicate (`assigneeFilter`) applied to the contacts list, the companies list, the deals board/column/list and the tasks list, so every surface agrees.
4. **Bulk assign is bounded and workspace-scoped.** `POST /api/{contacts,deals}/assign` takes at most 200 ids, checks every row with `forbidRecord(c, 'update', row)` (a member cannot reassign a colleague's record), and updates only rows whose `workspace_id` matches the resolved workspace.
5. **Links are validated, not trusted.** `hasForeignLink` checks `companies`/`contacts`/`deals` ids against the resolved workspace on contact, deal, task, activity and file writes; a mismatch is `400 cross_workspace_link`, never a silent null and never a distinguishable 403.
6. **Member edits follow the delete rule.** Every PATCH handler (and the avatar `PUT`) reads the row first and returns `403 forbidden` for a member touching someone else's record, writing nothing.

**Consequences.** The `record_visibility = 'assigned'` read-side SQL and the UI that shows assignees are still open; the API and the permission module are ready for both.

## D-018 — One bulk-assign helper, and a members endpoint for pickers (Step 5 UI)

**Date:** 2026-11-14 · **Status:** accepted · **Prompt:** 2, Step 5 (completion)

1. **Bulk assign lives in one place.** `src/worker/routes/assign.ts` exports `bulkAssign(c, table)`; the contacts and deals routes are one-line handlers over it. The only per-table difference (deals bump `version`) is a flag inside the helper, so the id bounds, assignee validation, per-row permission check and workspace-scoped UPDATE cannot drift apart.
2. **`GET /api/members` is deliberately minimal.** Anyone who can view the workspace gets `{ id, name, role, isYou }` for active members, because assignees and attribution are shown next to the data. `email` is only returned to owner/admin; the full team surface (emails, invitations, role changes) stays in Step 6 and is not implied by this endpoint.
3. **Assignment is inline, not a form.** Detail pages and the deal drawer patch `assigneeId` directly through the same PATCH the API already validates, so there is one write path for a change of assignee; only bulk changes use `/assign`.
4. **Selection is page-local.** The contacts table and the deals list keep their selection in component state, clear it after a successful assign, and never persist it across navigation.

**Consequences.** Step 6 reuses `/members` for the team page (adding emails and status behind `manage_members`), and the picker needs no new endpoint when invitations arrive.

## D-019 — Counters in memory first, D1 only when a limit is crossed

**Date:** 2026-12-06 · **Status:** accepted · **Prompt:** security review before deployment

**Decision.** The unauthenticated limiters — failed sign-ins (10/min per address) and public lead forms (20/min per address) — no longer upsert `rate_limits` on every attempt. The count lives in the isolate; the first request of a window reads the shared row once (so an address blocked by another isolate, or before a restart, stays blocked) and the row is written once, when the window is first exceeded. The authenticated buckets keep their per-request increment but remember an exhausted window in the isolate, so retrying a `429` no longer writes either.

**Options.**

1. Keep the upsert per attempt (previous behaviour). Rejected: a bad token is an unauthenticated write trigger, so the limiter is itself the amplification vector it exists to stop.
2. Drop D1 entirely and keep the counter only in memory. Rejected: an address blocked in one isolate would be unknown to the next, and nothing survives an isolate restart.
3. Memory-first with one shared read per window and one write per blocked window (chosen). Writes fall from one per attempt to at most one per address per minute; reads add one indexed lookup per new address per window.
4. Durable Object or KV counters. A new binding class the managed deployer does not support, or eventually-consistent reads that let parallel requests through.

**Consequences.**
- Enforcement is edge-local (per isolate), like Cloudflare's own rate limiting: a distributed flood is throttled in every isolate it reaches, and the persisted count lets the next isolate (or the next burst after a restart) pick up where the last one stopped.
- The counter state hangs off the `DB` binding, so counters never leak between environments or test harnesses.
- One refused sign-in or form post now costs no database write; blocked addresses still leave a row for operations to inspect.
- `upsertUser` only writes when the verified profile actually changed, so authenticated polling no longer rewrites `users` on every request.
