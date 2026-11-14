# Report 05 — Pagination and bounds (Master Prompt 1, Step 4)

Date: 2026-11-14 · Status: **done** for the API and the screens; browser interaction not exercised, automated tests still blocked.

## What changed

| File | Change |
| --- | --- |
| `src/shared/pagination.ts` | New shared contract: `Page<T>`, `readPaging()`, `pageOf()`, `MAX_PAGE_SIZE = 100` |
| `routes/contacts.ts` | Uses `readPaging` (default 25, max 100), returns `hasMore`, count join now tenant-safe (B-16) |
| `routes/companies.ts` | Server pagination + `sort=name\|recent` + `total` (was `LIMIT 200`, no total) |
| `routes/tasks.ts` | `status=open\|done\|all`, `q`, `contactId`, `dealId`, paging + `total` (was `LIMIT 300`) |
| `routes/activities.ts` | New `GET /api/activities?contactId\|dealId\|companyId` paginated timeline; rejects unfiltered requests with 400 |
| `routes/deals.ts` | Removed the 500 cap. Three modes: board `perStage` (window function), per-column keyset cursor `stage+cursor+limit`, paginated list `view=list` |
| `routes/workspace.ts` | `GET /api/search?type=…` paginated "view all" mode; grouped palette mode unchanged |
| contacts/companies/deals detail | Now return `activityTotal` so the UI knows whether more activity exists |
| `src/app/lib/api.ts` | New hooks: `useDealsBoard`, `useDealsList`, `fetchStageSlice`, paginated `useCompanies`/`useTasks`/`useActivities`, `useSearchAll` |
| `components/Pagination.tsx` | Shared page footer |
| `components/records.tsx` | `ActivityTimeline` — first page from detail + "Load more activity" via the paginated endpoint |
| `pages/Companies.tsx`, `Tasks.tsx`, `Deals.tsx`, `ContactDetail.tsx`, `CompanyDetail.tsx` | Wired to the new endpoints; board has per-column "Show more", list view paginates |
| `pages/SearchResults.tsx`, `CommandPalette.tsx`, `App.tsx` | "View all {contacts,companies,deals}" links and a paginated `/search` route |
| `docs/limits.md`, `docs/decisions.md` (D-005), `docs/bug-ledger.md`, `documentation.md` | Updated limits, paging design, B-03/B-16 resolved, API reference |

## Pass / fail

Live checks against the running Worker with the seeded workspace (`node fetch`, 21 assertions):

| # | Check | Result |
| --- | --- | --- |
| 1 | Contacts `pageSize=500` capped to 100 | **PASS** |
| 2 | Contacts returns `total` + `hasMore` | **PASS** (total 22, hasMore false) |
| 3 | Contacts never returns more rows than `pageSize` | **PASS** |
| 4 | `pageSize=0` floors to 1 | **PASS** |
| 5 | Companies paginated with total (was unbounded 200) | **PASS** (pageSize 100, total 8) |
| 6 | Companies search filters + paginates | **PASS** (first run wrongly expected the volume fixture's names; re-checked: `q=Northwind` returns Northwind Traders, `pageSize=3&page=1` → page 1, 3 items, hasMore true) |
| 7 | Tasks `status=open` + page size + hasMore | **PASS** (total 8, hasMore true) |
| 8 | Tasks page 2 returns different rows | **PASS** |
| 9 | Tasks `status=done` returns only completed | **PASS** |
| 10 | Board caps each stage at `perStage` | **PASS** (3 per stage) |
| 11 | Board reports `hasMore` per stage | **PASS** (won: true) |
| 12 | Stage slice returns `nextCursor` | **PASS** (`7\|<uuid>`) |
| 13 | Cursor page repeats no rows | **PASS** |
| 14 | Cursor page stays in the requested stage | **PASS** |
| 15 | Deal list view paginates with total | **PASS** (total 26) |
| 16 | Activities paginated by contact | **PASS** (total 2) |
| 17 | Activities rejects an unfiltered request | **PASS** (400) |
| 18 | Palette search stays grouped (5 per type) | **PASS** |
| 19 | Search "view all" paginated with total | **PASS** (total 7) |
| 20 | Contact detail exposes `activityTotal` | **PASS** |
| 21 | Deal detail exposes `activityTotal` | **PASS** |
| 22 | Typecheck | **PASS** (`tsc --noEmit` 0) |
| 23 | Build | **PASS** (`vite build` 0) |
| 24 | No leftover dev server/workerd | **PASS** (listeners 0, workerd 0) |
| 25 | Automated tests | **NOT RUN** — Bun incompatible; the 21 checks above were ad-hoc, not a committed test |
| 26 | Browser interaction (Show more, pagination clicks, drag after paging) | **NOT DONE** — no UI click-through was performed |
| 27 | Production D1 behaviour | **NOT RUN** |

## Browser pass (follow-up request, 2026-11-14)

Run against the dev server on `:5280` with a temporary volume fixture (128 companies, 88 open tasks, 93 lead deals, 60 activities on one contact). The fixture and every row it created were deleted afterwards and the one dragged card was moved back to Lead (counts restored: 8 companies, 26 deals, 10 tasks, 22 contacts).

| # | Flow | Result |
| --- | --- | --- |
| B1 | Companies: footer reads `Page 1 of 6 · 128 companies`, 25 cards | **PASS** |
| B2 | Companies: Next page → `Page 2 of 6`, rows change (first card `ZZ Test Company 114`) | **PASS** |
| B3 | Companies: searching from page 2 resets to page 1 and shows the single match | **PASS** |
| B4 | Tasks: `Page 1 of 4 · 90 tasks`, 25 rows; Next → `Page 2 of 4`, rows change | **PASS** |
| B5 | Tasks: status filter `Done` from page 2 resets to page 1 (2 tasks, no pager) | **PASS** |
| B6 | Board: Lead renders exactly 60 cards with "Show more", other stages complete | **PASS** |
| B7 | Board: "Show more" on Lead → 93 cards, button disappears, header total rises | **PASS** |
| B8 | Board: drag a Lead card to Qualified after loading extras → `PATCH` 200, Lead 92 / Qualified 4, extras survive (not reset to 60) | **PASS** |
| B9 | Drag persists: detail endpoint reports `stage: qualified`, position 6 | **PASS** |
| B10 | Board reload: slice back to 60, moved card still in Qualified, no duplicates | **PASS** |
| B11 | Deals list: `Page 1 of 3 · 116 deals`, 50 rows; Next → `Page 2 of 3`, rows change | **PASS** |
| B12 | Contact timeline: 50 entries + "Load more activity" → 60 entries, button disappears | **PASS** |
| B13 | Create/edit/delete dialogs | **NOT VERIFIED** — the shared browser tab is hidden (`document.visibilityState === 'hidden'`), so `requestAnimationFrame` never fires and framer-motion never completes mount/exit; dialogs stay in the DOM at their initial frame and their events cannot be driven. Not an app regression, but the cache-key fix in B-19 was therefore only checked by reading code |

### Bugs found and fixed during the browser pass

1. **Stale invalidation keys (B-19).** `DealForm`, the deal drawer's stage change and the drawer's delete still invalidated `['deals']`, a key that no longer exists after the board/list split, so created/edited/deleted deals never refreshed the board or list. Contact and company deletes had the same gap. Now they invalidate `deals-board` and `deals-list` as well.
2. **Drag wiped loaded pages (B-20).** `resetExtras()` cleared the "Show more" pages after every mutation, so a drag made the extra cards vanish. It now keeps the loaded pages and only re-offers "Show more".

Both fixes are in the working tree; typecheck and build pass after them.

## Notes and known gaps

- Board header now says "… open deals loaded" because a board request returns a slice per stage, not a full count. A full per-stage count is intentionally not computed per request.
- Ordering inside a stage changed from `position, updated_at DESC` to `position, id` so the keyset cursor is deterministic (D-005). Cards with identical positions now sort by id rather than recency.
- Dragging after loading extra cards invalidates the board query and resets "Show more" slices — deliberate, so the visible slice matches the server.
- B-06 (Kanban concurrency) is untouched: `position` is still client-supplied and last-write-wins; that is Step 5.
- Search remains `LIKE '%term%'`; pagination bounds it, it does not make it indexed (B-18).
- Silent input truncation (field caps) is unchanged; that belongs to the shared validation step.

## Next step (awaiting permission)

Prompt 1, Step 5 — safe Kanban ordering: server-computed positions between neighbours, gap rebalancing, stale-write rejection with a version/`updated_at` check, and concurrency tests.
