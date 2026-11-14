# Report 04 — Indexes and referential integrity (Master Prompt 1, Step 3)

Date: 2026-11-14 · Status: **done**, with one target query unresolved (Q18) and one not addressable by indexing (Q12).

## What changed

| File | Change |
| --- | --- |
| `migrations/0002_query_plan_indexes.sql` | New. Five indexes, each tied to a measured plan (Q2, Q6, Q9, Q13–Q16, Q19) |
| `src/worker/db.ts` | `SCHEMA_VERSION` 1 → 2 |
| `scripts/dev/orphan-check.sql` | New. 12 integrity checks (all relation edges + empty object keys) |
| `docs/decisions.md` | D-003: application-level cascades, no foreign keys (with the reasoning) |
| `docs/query-plans.md` | New "After 0002" section: before/after plans and timings, plus what remains |
| `docs/bug-ledger.md` | Performance follow-ups recorded |
| `docs/dev` fixtures | `seed-volume.sql`, `query-plan-queries.sql`, `orphan-check.sql` (reproducible measurement) |

No route, query or UI logic changed. No query was rewritten.

## Indexes added (only the justified ones)

| Index | Query | Measured effect |
| --- | --- | --- |
| `contacts(owner_sub, last_name, first_name)` | Q2 contacts sorted by name | 32 ms `SCAN` + sort → **1 ms** index order |
| `deals(owner_sub, company_id, stage, value)` | Q6 companies list | **1023 ms** → **2 ms**; both per-company deal scans became covering index searches |
| `tasks(owner_sub, done_at IS NOT NULL, due_at IS NULL, due_at, created_at DESC)` | Q9 tasks list | **462 ms** → **3 ms**; temp sort gone |
| `contacts(owner_sub, created_at)` | Q19 new contacts 30d | `SCAN` → covering range, 9 → **3 ms** |
| `deals(owner_sub, stage, close_date, value)` | Q13–Q16 overview aggregates | pipeline `SCAN` → covering index; stage totals 19 → **2 ms**; won-month 2 → **1 ms**; revenue 5 → **1 ms** |

Rejected after measurement: a tasks partial ordering index (planner never chose it — only usable with `INDEXED BY`, so it would be dead weight), `deals(owner_sub, updated_at)` (removes a 5 ms sort while `LIKE %…%` still scans), FTS5 (needs a D1 feasibility test first).

## Pass / fail

| # | Check | Result | Evidence |
| --- | --- | --- | --- |
| 1 | Migration applies to a fresh database | **PASS** | fresh `.qp-final`: `0001`, then `0002`, "Applied 2 migration(s)" |
| 2 | Migration applies to the existing dev database | **PASS** | `npm run migrate` → `▶ 0002`, "Applied 1 migration(s); 2 total"; 14 indexes present |
| 3 | App boots at `SCHEMA_VERSION = 2` | **PASS** | dev server `/api/health` 200, `/api/me` 200 |
| 4 | Q2 improved | **PASS** | 32 → 1 ms, scan+sort removed |
| 5 | Q6 improved | **PASS** | 1023 → 2 ms, covering index on both subqueries |
| 6 | Q9 improved | **PASS** | 462 → 3 ms (expression index) |
| 7 | Q13 improved | **PASS** | `SCAN deals` → covering index search |
| 8 | Q14/Q15/Q16 improved | **PASS** | 2→1, 19→2, 5→1 ms |
| 9 | Q19 improved | **PASS** | 9 → 3 ms, scan removed |
| 10 | Q18 (overview upcoming tasks) improved | **FAIL** | 278 → 260 ms; planner prefers `tasks_owner`; candidate index unusable without a query hint, so it was not shipped |
| 11 | Q12 (search deals) | **NOT ADDRESSABLE** | `title LIKE '%term%'` cannot use a B-tree; still a 4 ms scan. Needs FTS5 or query redesign |
| 12 | No regression in the other 12 queries | **PASS** | plans unchanged; all 0–5 ms |
| 13 | Orphan checks pass on seeded data | **PASS** | all 12 checks returned 0 |
| 14 | FK vs cascade decision documented | **PASS** | `docs/decisions.md` D-003 |
| 15 | Typecheck / build | **PASS** | `tsc --noEmit` 0, `npm run build` 0 |
| 16 | Automated tests for indexes/integrity | **NOT RUN** | test runner still blocked (Bun binary incompatible on this Windows build) |
| 17 | Production D1 measurement | **NOT RUN** | requires a deployed database |

## Effect of measurement on the migration (disclosed)

`0002` was first drafted with a partial `tasks_open_due` index. Measurement showed no plan used it (Q18 unchanged), so it was removed and the expression index for Q9 added **before `0002` was applied to any persistent database** — only throwaway `.qp-*` directories had seen the first draft. The shipped `0002` is the measured version. No applied migration was edited.

## Rollback

Every index is additive and independent:

```sql
DROP INDEX IF EXISTS contacts_owner_name;
DROP INDEX IF EXISTS deals_owner_company;
DROP INDEX IF EXISTS contacts_owner_created;
DROP INDEX IF EXISTS deals_owner_stage_close;
DROP INDEX IF EXISTS tasks_owner_order;
```

Dropping them and setting `SCHEMA_VERSION = 1` restores the previous behaviour exactly (the 0002 row would need deleting from `schema_migrations` only if the version is also lowered).

## Remaining risks

- Q18 stays at ~260 ms on 50k tasks (~33k open) because its `ORDER BY` mixes boolean expressions; fixing it needs a query change (split open/done queries or an `INDEXED BY` hint), which is outside an index-only step.
- Five new indexes add write cost to contacts/deals/tasks inserts; not measured under write load.
- B-05 (company delete orphans file rows/objects) is now *detectable* via `scripts/dev/orphan-check.sql` but still unfixed.
- Timings remain local Miniflare, single-run, warm cache.

## Next step (awaiting permission)

Prompt 1, Step 4 — pagination and bounds: server-side pagination/sorting/filtering for companies, tasks, activities and search; per-stage cursor loading for the Kanban instead of the 500 cap; enforce a maximum page size everywhere (see `docs/limits.md`).
