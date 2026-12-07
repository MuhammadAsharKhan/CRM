# Report 06 — Safe Kanban ordering (Master Prompt 1, Step 5)

Date: 2026-11-14 · Status: **done** — 25/25 concurrency checks pass, UI drag verified, typecheck and build green. Automated `bun test` still blocked (unchanged from Step 1).

## What the step asked for

> Make position updates concurrency-aware: server computes the position between neighbours, rebalances when gaps get too small, and rejects or merges stale writes. Add tests simulating simultaneous moves in the same stage and across stages.

## What changed

| File | Change |
| --- | --- |
| `migrations/0003_deal_version.sql` | `ALTER TABLE deals ADD COLUMN version INTEGER NOT NULL DEFAULT 0` |
| `src/worker/db.ts` | `SCHEMA_VERSION = 3`; `mapDeal` returns `version` |
| `src/shared/types.ts` | `Deal.version` |
| `src/worker/routes/deals.ts` | `MOVE_POSITION_SQL` (position computed inside the `UPDATE`), `validateNeighbours`, `rebalanceStage`, `rebalanceIfTight`, stale-write check, version bump on every write |
| `src/app/pages/Deals.tsx` | Drag sends `{ stage, afterId, beforeId, version }`; on `409` it drops the optimistic preview, toasts and refetches the board |
| `src/app/lib/api.ts` | `useApiMutation` accepts an `onError` handler |
| `scripts/dev/kanban-concurrency.mjs` | Executable concurrency check (creates and deletes its own deals) |
| `docs/decisions.md` | D-006 |
| `documentation.md` | PATCH contract documented |

## How ordering works now

1. The drag ends with two neighbours: `afterId` (the card that ends up above) and `beforeId` (the card below). Either may be `null` for the top/bottom of a column.
2. `PATCH /api/deals/:id` validates that both neighbours exist, are in the target stage, and are not the card itself.
3. `version` is compared with the stored one. A mismatch returns `409 stale_write` **before** any write, with the current deal in the body.
4. The position is computed by `MOVE_POSITION_SQL` inside the same `UPDATE`: `(above + below) / 2`, `above + 1024`, `below - 1024`, or `1024` for an empty column.
5. `rebalanceIfTight` renumbers the stage to `1024, 2048, …` if any adjacent pair is closer than `MIN_GAP = 1e-3`.

## Pass / fail — `node scripts/dev/kanban-concurrency.mjs`

| # | Check | Result |
| --- | --- | --- |
| 1 | `POST /deals` returns a version token | **PASS** (0) |
| 2 | Board payload carries `version` | **PASS** |
| 3 | Move between neighbours succeeds | **PASS** (200) |
| 4 | Server computes a position strictly between neighbours | **PASS** (3070.5 between 3070 and 3071) |
| 5 | Move bumps the version | **PASS** (0 → 1) |
| 6 | Stale version rejected with `409` | **PASS** (`stale_write`) |
| 7 | `409` returns the current deal for merging | **PASS** |
| 8 | Rejected write did not change the row | **PASS** |
| 9 | Unknown neighbour rejected | **PASS** (`409 invalid_neighbour`) |
| 10 | 8 simultaneous appends into one slot all succeed | **PASS** (8×200) |
| 11 | No two cards share a position | **PASS** (12 cards, 12 unique) |
| 12 | Column returned in non-decreasing position order | **PASS** |
| 13 | No card lost or duplicated by parallel writes | **PASS** |
| 14 | Every appended card sits below the anchor | **PASS** |
| 15 | 6 simultaneous cross-stage moves all succeed | **PASS** (6×200) |
| 16 | Moved cards all landed in the target stage | **PASS** |
| 17 | Target stage stayed unique | **PASS** |
| 18 | Moved cards sit above the card they were dropped on | **PASS** |
| 19 | 22 progressively tighter inserts all succeed | **PASS** |
| 20 | A rebalance fired before the gap collapsed | **PASS** |
| 21 | Nested cards stay ordered between L and R after rebalancing | **PASS** |
| 22 | Positions remain unique after rebalancing | **PASS** |
| 23 | Moving a card below the last one succeeds | **PASS** |
| 24 | Card is now last in the column | **PASS** |
| 25 | Test fixture cleaned up | **PASS** (0 rows left) |

Supporting checks: `tsc --noEmit` exit 0, `vite build` exit 0, migration applied locally (`schema_migrations` = 1, 2, 3; `deals.version` present).

UI drag (dev server + preview browser): dragging "Compliance reporting suite" from Lead to Proposal sent `{"stage":"proposal","afterId":"7745…","beforeId":null,"version":0}`, got `200` with `position: 1034, version: 1`, and the card moved. The card was then restored to Lead/position 5.

## Failures found while doing the step

1. **First implementation had a race.** Reading the neighbours and then writing in a second statement let 8 concurrent appends compute the same `anchor + 1024` — the run showed "no two cards share a position" failing. Fixed by moving the computation into the `UPDATE` (`MOVE_POSITION_SQL`); the same test then passed.
2. **Three assertions in my first test script were wrong**, not the code: it assumed new cards are created at the bottom (they go to the top) and that repeated inserts between the *same* two cards shrink the gap (they recompute the same midpoint). Both were rewritten; the shrinking-gap test now nests each new card between the previous one and the same lower neighbour.

## Not covered / limitations

- **No unit tests.** `bun test` is still unusable on this machine, so Step 5's "tests simulating simultaneous moves" are the executable script above, not a committed test suite with assertions in CI. That gap is Step 10's job.
- **Neighbour protection is best-effort.** `version` protects the card being dragged; if someone moves a *neighbour* at the same instant, the move is either rejected (`neighbour_moved`) or lands next to the new position. The client refetches on any `409`.
- **Rebalance cost.** Renumbering one stage is O(cards in stage) writes in batches of 50. Fine at current volumes (hundreds), not measured at 20k deals in one stage.
- **Browser dialogs still can't be driven** in this environment (hidden tab ⇒ framer-motion never completes), so the "New deal" path was exercised only through the API.

## Next step (awaiting permission)

Prompt 1, Step 6 — validation and errors: shared request/response schemas, stable error codes, mass-assignment protection and idempotency keys.
