# Query plans — measured evidence

Measured: 2026-11-14 · Engine: local D1 (Miniflare/workerd SQLite) · Method: `EXPLAIN QUERY PLAN` plus real execution timings, after `ANALYZE`.

Reproduce:

```sh
rm -rf .qp-state
npm run migrate -- --persist-to .qp-state
npx wrangler d1 execute crm --local --persist-to .qp-state --file=scripts/dev/seed-volume.sql
npx wrangler d1 execute crm --local --persist-to .qp-state --json --file=scripts/dev/query-plan-queries.sql
```

No indexes were added for this measurement. The schema is exactly `migrations/0001_baseline.sql`.

## Dataset

| Table | Rows |
| --- | --- |
| companies | 10,000 |
| contacts | 50,000 |
| deals | 20,000 |
| tasks | 50,000 |
| activities | 200,000 |

Single owner (`local-user`), so every query's `owner_sub` filter selects the whole table — the same shape as a real single-tenant instance at that volume.

## Results

| # | Query (route) | Plan | Full scan? | Temp B-tree | Time | Verdict |
| --- | --- | --- | --- | --- | --- | --- |
| Q1 | Contacts list, default sort (`GET /contacts`) | `SEARCH c USING INDEX contacts_owner (owner_sub=?)` + PK lookup on `companies` | no | no | 0 ms | **PASS** — index order matches `ORDER BY last_activity_at DESC` |
| Q2 | Contacts list, sort by name | **`SCAN c`** + PK lookup | **YES** | yes (ORDER BY) | 31 ms | **FAIL** — no index on `last_name, first_name`; sorts 50k rows per page request |
| Q3 | Contacts list, status + company filter | `SEARCH contacts_company (owner_sub, company_id)` + PK lookup | no | yes (ORDER BY) | 0 ms | **PASS** — narrow range; sorts only the matched company's contacts |
| Q4 | Contacts list, text search | `SEARCH contacts_owner` + `LIKE` filter | no | no | 4 ms | **WARN** — walks the owner partition until 25 matches; unresolvable with a B-tree (`%term%`) |
| Q5 | Contacts count | `SEARCH ... COVERING INDEX contacts_company` | no | no | 14 ms | **PASS** — covering index, no table access |
| Q6 | Companies list (`GET /companies`, 200 rows) | `SEARCH companies_owner` + **`SCAN d` twice per company** | **YES** (2 × 20k rows per company) | no | **886 ms** | **FAIL** — the two correlated deal subqueries have no `deals(owner_sub, company_id)` index |
| Q7 | Companies list with search | `SEARCH companies_owner` + `SEARCH contacts_company` | no | no | 4 ms | **PASS** — but the 3 `LIKE` filters still scan the owner's companies (10k) |
| Q8 | Deals list / Kanban (`GET /deals`, 500) | `SEARCH deals_owner (owner_sub=?)` + PK lookups | no | yes (last ORDER BY term) | 5 ms | **WARN** — reads all 20k deals then sorts for `LIMIT 500`; truncates at 500 anyway (B-03) |
| Q9 | Tasks list (`GET /tasks`, 300) | `SEARCH tasks_owner (owner_sub=?)` + PK lookups | no | yes (ORDER BY) | **372 ms** | **FAIL** — `ORDER BY done_at IS NOT NULL, due_at IS NULL, …` defeats the index order, so all 50k rows are sorted |
| Q10 | Search: contacts | `SEARCH contacts_owner` | no | no | 0 ms | **PASS** — walks `last_activity_at` order until 5 hits |
| Q11 | Search: companies | `SEARCH companies_owner` | no | no | 1 ms | **PASS** — ordered walk until 5 hits |
| Q12 | Search: deals | **`SCAN deals`** | **YES** | yes (ORDER BY) | 3 ms | **FAIL** — no usable predicate on `title LIKE`, sorts 20k |
| Q13 | Overview: pipeline value | **`SCAN deals`** | **YES** | no | 4 ms | **FAIL** — `SUM(value) … stage NOT IN ('won','lost')` cannot use `deals_owner` |
| Q14 | Overview: won this month | `SEARCH deals_owner (owner_sub=?, stage=?)` | no | no | 2 ms | **WARN** — `close_date` range is filtered after the index range (all won deals) |
| Q15 | Overview: stage totals | `SEARCH deals_owner (owner_sub=?)` | no | no | 16 ms | **WARN** — reads every deal index entry to `GROUP BY stage` (20k) |
| Q16 | Overview: revenue series | `SEARCH deals_owner (owner_sub=?, stage=?)` | no | yes (GROUP BY) | 3 ms | **WARN** — same as Q14, plus a grouping sort |
| Q17 | Overview: recent activity | `SEARCH activities_owner (owner_sub=?)` | no | no | 1 ms | **PASS** — index order matches `created_at DESC`, `LIMIT 8` stops early |
| Q18 | Overview: upcoming tasks | `SEARCH tasks_owner (owner_sub=?, done_at=?)` | no | yes (ORDER BY) | **251 ms** | **FAIL** — reads/sorts ~33k open tasks for `LIMIT 6` |
| Q19 | Overview: new contacts (30d) | **`SCAN contacts`** | **YES** | no | 8 ms | **FAIL** — no index on `created_at` |
| Q20 | Overview: tasks due (24h) | `SEARCH tasks_owner` covering (`owner_sub, done_at, due_at` range) | no | no | 1 ms | **PASS** — covering index, tight range |
| Q21 | Contact detail: timeline | `SEARCH activities_contact (owner_sub, contact_id)` | no | no | 0 ms | **PASS** — purpose-built index |
| Q22 | Company detail: contacts | `SEARCH contacts_company` | no | yes (ORDER BY) | 0 ms | **PASS** — narrow range, small sort |

## Summary

- **6 queries perform a full table scan**: Q2, Q6 (twice per company), Q12, Q13, Q19.
- **9 queries sort in a temp B-tree**: Q2, Q3, Q8, Q9, Q12, Q16, Q18, Q22 (Q16 is GROUP BY).
- **Hot spots by measured time**: Q6 **886 ms**, Q9 **372 ms**, Q18 **251 ms**, Q2 **31 ms**, Q15 16 ms, Q19 8 ms.
- Everything else is index-served with tight ranges (0–5 ms).
- Q6's cost scales as `companies_returned × deals`, so it degrades fastest: at 10k companies it would be ~50× worse than measured.

## Candidate indexes (NOT applied — Step 3 decision)

Listed only as evidence-backed options; Step 3 will choose and verify them against these same plans.

| Candidate | Targets | Expected effect |
| --- | --- | --- |
| `contacts(owner_sub, last_name, first_name)` | Q2 | removes the 50k sort and the scan |
| `deals(owner_sub, company_id, stage, value)` | Q6 | turns both per-company deal scans into index range reads |
| `tasks(owner_sub, done_at, due_at)` — already exists but expression ordering blocks it; option: index `(owner_sub, due_at)` and simplify the `ORDER BY`, or add `(owner_sub, done_at, due_at)`-friendly ordering | Q9, Q18 | removes the 50k/33k sorts |
| `contacts(owner_sub, created_at)` | Q19 | range read for the 30-day count |
| `deals(owner_sub, stage, close_date)` | Q14, Q16 | pushes the date range into the index |
| `deals(owner_sub, updated_at)` | Q12 | avoids the sort, though `LIKE '%…%'` still scans |
| FTS5 for contact/company/deal name search | Q4, Q7, Q10–Q12 | only worth it if search volume justifies the maintenance cost; needs a D1 FTS check first |

## Caveats

- Timings are **local Miniflare on this machine**, single run, warm cache; they show relative cost and plan shape, not production latency.
- `ANALYZE` was run, so these are the plans the real database would choose with statistics present.
- Row counts per owner are exaggerated for a single instance (200k activities for one owner); a multi-tenant instance would have fewer rows per owner, but the plan *shape* is identical because every query filters only `owner_sub`.
- `EXPLAIN QUERY PLAN` reflects SQLite's plan, which D1 uses; production may differ slightly in page-cache behaviour only.

---

# After 0002 — measured effect of the added indexes

Same dataset, same queries, same machine. "Before" was captured by dropping the five new indexes and re-running `ANALYZE` in the same database, so both columns share one data set and one planner.

| # | Query | Before | After | Plan change |
| --- | --- | --- | --- | --- |
| Q2 | Contacts sorted by name | 32 ms, `SCAN c` + temp sort | **1 ms** | `SEARCH c USING INDEX contacts_owner_name` — scan and sort gone |
| Q6 | Companies list | **1023 ms**, `SCAN d` twice per company | **2 ms** | both deal subqueries now `SEARCH d USING COVERING INDEX deals_owner_company` |
| Q9 | Tasks list | **462 ms**, `SEARCH tasks_owner` + temp sort | **3 ms** | `SEARCH t USING INDEX tasks_owner_order` — sort gone |
| Q13 | Overview: pipeline value | `SCAN deals` | 3 ms | `SEARCH deals USING COVERING INDEX deals_owner_stage_close` |
| Q14 | Overview: won this month | 2 ms, stage range then date filter | 1 ms | `close_date>?` pushed into the covering index |
| Q15 | Overview: stage totals | 19 ms, read whole owner index | **2 ms** | covering index, no table access |
| Q16 | Overview: revenue series | 5 ms | 1 ms | covering index + date range |
| Q19 | Overview: new contacts | 9 ms, `SCAN contacts` | **3 ms** | `SEARCH … COVERING INDEX contacts_owner_created` |
| Q1, Q3–Q5, Q7, Q8, Q10–Q12, Q17, Q18, Q20–Q22 | unchanged plans | — | 0–5 ms | no index justified |

## Still not resolved after 0002

1. **Q18 (overview upcoming tasks) — 278 → 260 ms.** The partial index `tasks(owner_sub, due_at IS NULL, due_at) WHERE done_at IS NULL` is *usable* (`INDEXED BY` forces it) but the planner prefers `tasks_owner`, so it would be a dead index and was **not** shipped. Fixing this needs a query change (an `INDEXED BY` hint or splitting open/done task queries), which is outside "add indexes".
2. **Q12 (search deals) — still `SCAN deals`, 4 ms.** `title LIKE '%term%'` cannot use a B-tree; only FTS5 would help. Sorting 20k rows remains, but it is the cheapest scan measured.
3. **Q4/Q7/Q10/Q11** remain ordered walks with `LIKE` filters over 10k–50k rows (0–5 ms). Same FTS5 caveat.
4. **Q8 deals list** still sorts by `updated_at` via temp B-tree (5 ms) and still truncates at 500 rows (B-03), which is a pagination problem, not an indexing one.

## Indexes added (0002_query_plan_indexes.sql)

| Index | Query |
| --- | --- |
| `contacts(owner_sub, last_name, first_name)` | Q2 |
| `deals(owner_sub, company_id, stage, value)` | Q6 |
| `tasks(owner_sub, done_at IS NOT NULL, due_at IS NULL, due_at, created_at DESC)` | Q9 |
| `contacts(owner_sub, created_at)` | Q19 |
| `deals(owner_sub, stage, close_date, value)` | Q13–Q16 |

Considered and rejected: `deals(owner_sub, updated_at)` (would remove a 5 ms sort while `LIKE` still scans), the tasks partial order index (never chosen), and FTS5 (needs a D1 feasibility test first).
