# Bug ledger

Audit date: 2026-11-14. Every entry points at real code. Entries marked **[?]** are suspicions that need data or a reproduction before being called confirmed.

Severity: **critical** = blocks commercial use; **high** = wrong/lost data or security exposure; **medium** = incorrect behaviour under realistic conditions; **low** = polish/robustness.

| ID | Sev | Area | Issue | Evidence | Proposed fix | Regression test |
| --- | --- | --- | --- | --- | --- | --- |
| B-01 | critical | Auth | No authentication. Every visitor is `local-user` with full CRUD, including destructive workspace reset/clear. | `src/worker/auth.ts` `LOCAL_USER`; `src/worker/index.ts` mounts `requireUser` on all `/api` | Reintroduce identity + sessions, roles and a permission matrix (update.md C1–C2) | anonymous request to `/api/me` → 401; destructive routes → 403 |
| B-02 | high | Files | Stored XSS: uploads keep the browser-supplied MIME and are served **inline** with it. Uploading `text/html` or `image/svg+xml` returns a same-origin page that executes script. | `routes/files.ts` POST uses `file.type`; GET sets `Content-Type: row.mime`, `Content-Disposition: inline` unless `?download` | Sniff magic bytes, allowlist safe types, force `attachment` for non-image types, add `Content-Security-Policy: sandbox` on file responses | upload HTML/SVG → response is `attachment`/neutralised; MIME mismatch rejected |
| B-03 | high | Data loss (apparent) | Silent truncation, no totals or "more" affordance: deals 500, tasks 300, companies 200, contact/deal activities 50, company activities 30, search 5 per type. | `routes/deals.ts:16`, `tasks.ts:12`, `companies.ts:22`, `contacts.ts:55`, `deals.ts:28`, `companies.ts:36`, `workspace.ts:124-128` | Server pagination/cursors + bounded page size; UI "load more"/counts | seeded 600 deals → all reachable; API echoes `total` |
| B-04 | high | Files | `DELETE /api/workspace/data` deletes D1 rows only; R2 objects are never deleted → orphaned objects, unbounded storage. | `seed.ts` `clearWorkspace` (no bucket use); route `workspace.ts` passes no `env.FILES` | Collect keys, delete rows, then delete objects in batches; report failures | upload 3 files → clear → bucket empty |
| B-05 | medium | Data integrity | Deleting a company leaves `files` rows (and R2 objects) pointing at the deleted id. | `routes/companies.ts` DELETE touches contacts/deals/activities only | Delete or null company file rows + objects (match contact behaviour) | create company file → delete company → no dangling rows/objects |
| B-06 | medium | Deals | Kanban ordering is last-write-wins: `PATCH /deals/:id` stores any client `position`, with no version/`updated_at` check. Simultaneous drags overwrite each other. | `routes/deals.ts` PATCH binds `input.position` directly | Server-computed neighbour position, version column, 409 on stale writes, rebalance on gap exhaustion | concurrent move test (two clients, same stage) |
| B-07 | medium | Settings | Every new workspace is auto-seeded with demo companies/contacts/deals, in every environment, on first `/api/me`. | `routes/workspace.ts` `ensureWorkspace` → `seedWorkspace` | Seed only when `DEMO_MODE` is on; production starts empty | first call with DEMO_MODE off → zero records |
| B-08 | medium | Validation | Non-numeric JSON is written into numeric columns: `tasks.patch` binds `dueAt` verbatim; `deals` accepts any `position`; `value` relies on `Number()` coercion silently. | `routes/tasks.ts` PATCH; `routes/deals.ts` PATCH | Shared request schemas (zod-like) rejecting wrong types with 400 | PATCH task `{dueAt:"abc"}` → 400, row unchanged |
| B-09 | medium | Security | No rate limiting anywhere (mutations, search, uploads) and no CSP/security headers configured. | no limiter in `src/worker`; no `_headers`/`headers` block in `wrangler.jsonc`; `index.html` has no CSP | Cloudflare-native rate limiting + `_headers` for CSP, frame-ancestors, referrer-policy | header assertions in a smoke test |
| B-10 | low | API | Errors are free-form English strings; no stable error codes. `ApiError.code` is populated from `error` but never used. | `routes/*` `c.json({ error: 'First name is required.' })` | Stable `code` + human `message`; keep 500 generic | per-route error-code assertions |
| B-11 | low | Health | `/api/health` returns only `{ok:true}` — no version, schema version or binding status. | `src/worker/index.ts` | Extend per Prompt 1 Step 8 | health includes `appVersion`, `schemaVersion`, `database`, `files` |
| B-12 | low | Reporting | All money is hard-coded `en-US`/`USD`; month bucketing uses UTC; no workspace timezone/currency. | `src/app/lib/format.ts` `Intl.NumberFormat('en-US',{currency:'USD'})`; `routes/workspace.ts` `new Date(t)` | Workspace settings (timezone, locale, currency) applied to all formatting and aggregation | totals/labels match configured timezone/currency |
| B-13 | low | Build | Single 583 kB client chunk; no route-level splitting. | build output | `React.lazy` per route | chunk sizes below warning threshold |
| B-14 | low | Files [?) | Avatar `PUT` writes the new object before updating the row; if the row update fails the old key is not deleted and the new object is orphaned. Also the row update and object delete are not atomic. | `routes/files.ts` avatar PUT | Update row first, then put, then delete old; or accept and clean up in a job | simulated row-update failure leaves no orphan |
| B-15 | low | API [?) | Company-scoped file uploads (`companyId`) are supported by the API but no screen calls them; `FilesPanel` is only used on contact and deal views. | `routes/files.ts` vs `pages/ContactDetail.tsx`, `pages/Deals.tsx` | Either surface company files or drop the parameter | — |
| B-16 | low | Contacts [?) | Contact list `total` counts via a join on `companies` without an owner predicate on the joined side. With UUID ids it cannot inflate today, but the join is not tenant-safe by construction. | `routes/contacts.ts` count query | Add `AND co.owner_sub = c.owner_sub` | seeded cross-owner id collision test |
| B-17 | medium | Performance | Overview "upcoming tasks" sorts ~33k open tasks for a `LIMIT 6` (260 ms at 50k tasks). Measured: the partial order index is usable only with `INDEXED BY`, and the planner prefers `tasks_owner`. | `docs/query-plans.md` Q18 | Split open/done task queries, or add an `INDEXED BY` hint / simplify the `ORDER BY` | query-plan assertion + timing budget |
| B-18 | low | Performance | Global search over deals is a full scan; contact/company search are ordered walks with `LIKE %term%` filters, which no B-tree can serve. | `docs/query-plans.md` Q4, Q7, Q10–Q12 | Evaluate FTS5 on D1; otherwise accept and document | search latency at 50k rows |

## Resolved since the audit

| ID | Resolution | Evidence |
| --- | --- | --- |
| B-03 (silent truncation) | Every list endpoint is now windowed with `total`/`hasMore`; the deal board replaced its 500-row cap with per-stage slices and keyset cursors; "view all" search results are paginated. | `docs/limits.md`, `docs/reports/05-pagination-bounds.md` (21 API checks) |
| B-19 (stale cache keys) | Splitting the board into `deals-board`/`deals-list` left `DealForm`, the drawer stage change and the drawer delete invalidating only the removed `['deals']` key, so new/edited/deleted deals never refreshed the board or list. Contact and company deletes had the same gap. Keys updated. | `src/app/components/forms.tsx`, `src/app/pages/Deals.tsx` |
| B-20 (drag wiped loaded pages) | After "Show more", a drag reset the loaded slices, so the extra cards vanished under the cursor. The board now keeps loaded pages and only re-offers "Show more". | `src/app/pages/Deals.tsx` |
| B-06 (Kanban last-write-wins) | Moves now send `{ stage, afterId, beforeId, version }`; the server computes the position inside the `UPDATE`, rebalances when the gap drops below `1e-3`, and returns `409` with the current deal on a stale version or a vanished neighbour. | `docs/reports/06-safe-kanban-ordering.md` (25/25 checks), `scripts/dev/kanban-concurrency.mjs` |
| B-16 (count join) | The contacts count query now joins `companies` on `co.owner_sub = c.owner_sub`. | `src/worker/routes/contacts.ts` |

## Not investigated yet

- ~~Query plans at volume~~ — measured 2026-11-14; see `docs/query-plans.md` (6 full scans, 8 temp-sort plans).
- Concurrency behaviour of `position` under real parallel requests — needs a multi-client test.
- CSV injection, import flows, exports — features do not exist yet.
- Malware scanning of uploads — none; B-02 is the related exposure.
