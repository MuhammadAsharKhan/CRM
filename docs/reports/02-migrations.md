# Report 02 — Versioned migrations (Master Prompt 1, Step 2)

Date: 2026-11-14 · Status: **done** (one sub-item unverified: `--remote` execution)

## What changed

| File | Change |
| --- | --- |
| `migrations/0001_baseline.sql` | New. Reproduces the pre-migration schema exactly (7 tables, 9 indexes) plus `schema_migrations`; every statement `IF NOT EXISTS` |
| `scripts/migrate.mjs` | New runner: applies `migrations/*.sql` in filename order, records `version/name/applied_at`, skips applied ones, `--remote` and `--persist-to` flags |
| `package.json` | `migrate` → `node scripts/migrate.mjs`; `migrate:remote` → `… --remote` |
| `src/worker/db.ts` | Deleted `SCHEMA` + `ensureSchema()`. Added `SCHEMA_VERSION = 1`, `MigrationRequiredError`, `ensureSchemaVersion()` (cached per isolate, failures not cached) |
| `src/worker/db.ts` | `requireDb` now: no binding → `503 database_missing`; stale schema → `503 migration_required` (message names the required version and the command); read failure → `503 schema_check_failed` |
| `src/app/App.tsx` | Setup screen tells the operator to run `npm run migrate` |
| `docs/decisions.md` | D-001 (migrations over request-time DDL), D-002 (wrangler-based runner) |

No product behaviour changed other than the stale-schema guard.

## Pass / fail

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Baseline migration reproduces the old schema | **PASS** | fresh run created `activities, companies, contacts, deals, files, schema_migrations, tasks, workspaces` (8 tables) and 9 non-internal indexes |
| 2 | Runner applies and records a migration | **PASS** | `Applied 1 migration(s); 1 total (local).`; `schema_migrations` = `version 1, name baseline` |
| 3 | Runner is idempotent | **PASS** | second run: `— 0001_baseline.sql already applied` / `Schema up to date`, exit 0 |
| 4 | Migration is safe on the already-provisioned local DB | **PASS** | ran against the existing `.wrangler/state` DB; `/api/me` still 200 with the same `seededAt` |
| 5 | Request path no longer creates schema | **PASS** | `ensureSchema` removed from `db.ts`; no DDL in any request handler (`grep CREATE TABLE src/worker` → none) |
| 6 | App boots on a migrated DB | **PASS** | dev server: `/api/health` 200, `/api/me` 200 with workspace data |
| 7 | Stale schema returns 503 `migration_required` | **PASS** | fault injection: `SCHEMA_VERSION` forced to 99 → `/api/me` 503 `{"error":"migration_required","message":"… needs version 99 … npm run migrate …"}` |
| 8 | Guard clears after reverting the version | **PASS** | restored `SCHEMA_VERSION = 1` → `/api/me` 200 again (failure not cached in a way that sticks) |
| 9 | Fresh isolated database from empty state | **PASS** | `npm run migrate -- --persist-to .migrate-test` → 8 tables, 9 indexes, version 1 recorded; test dir removed |
| 10 | Typecheck | **PASS** | `tsc --noEmit` exit 0 |
| 11 | Build | **PASS** | `npm run build` exit 0 |
| 12 | `npm run migrate:remote` against real D1 | **NOT RUN** | needs an authenticated wrangler account and a real `database_id`; both absent here. Path is identical except the `--remote` flag. |
| 13 | Migration test in the automated suite | **NOT RUN** | test runner still blocked (Bun incompatible on this Windows build) |
| 14 | Backup / rollback rehearsal | **NOT RUN** | belongs to Prompt 1 Step 2's deploy-order doc; no backup tooling exists yet |

## Failure encountered during testing (and resolution)

Attempt 1 of the "fresh database" test was **invalid**: `.wrangler/state` could not be moved aside because a leftover Miniflare process from an earlier probe still held the SQLite files (`Device or resource busy`). Nothing was moved or deleted, so no data was lost, but the run reused the existing database and proved nothing.

Resolution: the runner gained a `--persist-to` passthrough, and the fresh test ran in an isolated directory (`.migrate-test`), which is the evidence in row 9.

## Risks / limits

- `--remote` is unverified; the only difference is `--remote`, but the D1 `database_id` in `wrangler.jsonc` is still the all-zeros placeholder.
- `SCHEMA_VERSION` is manually kept in sync with the highest migration; a mismatch would either falsely demand a migration or accept a too-old schema. A CI check comparing them is not implemented.
- The runner's SQL is string-interpolated for `--command` values; the only interpolated values are migration numbers/names derived from filenames and `Date.now()`. No user input reaches it.
- `0001` is `IF NOT EXISTS` everywhere, so it cannot fail on an existing DB — which also means it will **not** correct a drifted schema (e.g. a missing index added by hand). That asymmetry is accepted for a baseline.

## Next step (awaiting permission)

Prompt 1, Step 3 — indexes and referential integrity: add the missing indexes (tasks by owner + done_at + due_at and anything query plans justify), decide foreign keys vs. application-level cascades, add orphan-detection queries and tests. Note Step 1's `EXPLAIN QUERY PLAN` evidence is still outstanding and is a prerequisite for "indexes the query plans justify".
