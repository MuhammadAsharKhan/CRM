# Report 03 — Query-plan measurement (Prompt 1, Step 1 remainder)

Date: 2026-11-14 · Status: **done** · No indexes or application queries were changed.

## Method

1. Isolated local D1 (`.qp-state`) created with `npm run migrate -- --persist-to .qp-state`.
2. Seeded with `scripts/dev/seed-volume.sql` (recursive-CTE inserts): 10k companies, 50k contacts, 20k deals, 50k tasks, 200k activities — 14 s.
3. `ANALYZE` run so the planner has statistics.
4. `scripts/dev/query-plan-queries.sql`: 22 `EXPLAIN QUERY PLAN` statements mirroring the Worker's queries with literal parameters.
5. The same statements re-run without `EXPLAIN` to capture real durations.

## Pass / fail

| # | Check | Result |
| --- | --- | --- |
| 1 | Volume dataset seeded at the specified sizes | **PASS** | counts verified: 10000 / 50000 / 20000 / 50000 / 200000 |
| 2 | All 22 target queries have a captured plan | **PASS** | 22 statements in output |
| 3 | Full scans flagged | **PASS** | Q2, Q6 (×2 per company), Q12, Q13, Q19 |
| 4 | Timings captured | **PASS** | Q6 886 ms, Q9 372 ms, Q18 251 ms, Q2 31 ms, rest ≤ 16 ms |
| 5 | Written to `docs/query-plans.md` | **PASS** | per-query table + summary + candidate indexes marked NOT applied |
| 6 | No schema/index change made | **PASS** | `migrations/0001_baseline.sql` untouched; `git diff` has no schema edits |
| 7 | Typecheck still green | **PASS** | exit 0 |
| 8 | Fixture/state cleaned up | **PASS** | `.qp-state` (72 MB) and temp JSON/SQL files removed |
| 9 | Production D1 plans | **NOT RUN** | requires a deployed database; local SQLite planner is the same engine |

## Findings that matter

- **Q6 companies list is the worst query in the app: 886 ms** for 200 companies, because two correlated deal subqueries scan `deals` per row (≈4M row visits). It degrades linearly with company count.
- **Q9 tasks list 372 ms and Q18 upcoming tasks 251 ms**: both sort the whole owner partition because `ORDER BY done_at IS NOT NULL, due_at IS NULL, …` cannot use `tasks_owner(owner_sub, done_at, due_at)` as an index order.
- **Q2 contacts sorted by name scans 50k rows** and sorts them — 31 ms, and it is a one-click user action.
- **Q12/Q13/Q19 full-scan** their tables; cheap today (3–8 ms) but linear.
- Eight plans build a temp B-tree, seven of them for `ORDER BY`.
- Everything else (Q1, Q3, Q5, Q10, Q11, Q17, Q20, Q21, Q22) is index-served and fast.

## Risks / caveats

- Timings are single-run, warm-cache, local Miniflare on this machine — relative cost, not production latency.
- One owner holds all 300k rows, which exaggerates per-owner volume; plan *shape* is unchanged because every query filters on `owner_sub` only.
- `LIKE '%term%'` scans (Q4, Q7, Q10–Q12) cannot be fixed by B-tree indexes alone; that needs FTS5, which must first be verified on D1.

## Next step (awaiting permission)

Prompt 1, Step 3 — indexes and referential integrity, now evidence-backed by the candidate list in `docs/query-plans.md`.
