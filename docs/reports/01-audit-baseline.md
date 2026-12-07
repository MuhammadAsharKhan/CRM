# Report 01 — Audit & baseline (Master Prompt 1, Step 1)

Date: 2026-11-14 · Status: **partial** (2 of 5 sub-items complete; 3 blocked or outstanding)

Scope: the audit/baseline step only. No product features, no schema changes, no code changes.

## Deliverables

| File | Purpose |
| --- | --- |
| `docs/auth-reality.md` | Real identity model, resolves the update.md vs. code discrepancy |
| `docs/baseline.md` | typecheck/build/test/smoke results, environment notes |
| `docs/bug-ledger.md` | 16 entries (1 critical, 3 high, 5 medium, 7 low), each with evidence and proposed fix |
| `docs/limits.md` | 22 hard-coded limits with file/line |

## Pass / fail

| Item | Result | Evidence |
| --- | --- | --- |
| Read Worker routes, db, auth, files, seed, shared types, api hooks | **PASS** | all files read in full |
| Determine real auth model, document in `docs/auth-reality.md` | **PASS** | no auth exists; single `local-user`; `@freebuff/auth` removed |
| `docs/bug-ledger.md` with evidence + proposed fix + regression test | **PASS** | 16 entries, each citing file/line |
| Run typecheck | **PASS** | `tsc --noEmit` exit 0 |
| Run build | **PASS** | exit 0, `dist/crm/index.js` 110.67 kB, client chunk 583 kB |
| Run existing tests | **FAIL (blocked)** | Bun binary incompatible with this Windows build; tests never executed |
| `docs/baseline.md` | **PASS** | includes the failure above and what could not be measured |
| `docs/limits.md` | **PASS** | 22 limits |
| `EXPLAIN QUERY PLAN` at 50k/10k/20k/50k/200k volume | **NOT DONE** | needs a seeded volume DB and `wrangler d1 execute --local`; no results were fabricated |

## Notable findings

1. **Critical:** the app has no authentication at all — anyone who reaches the deployment shares one workspace with full destructive rights.
2. **High:** uploads are served back inline with the browser-supplied MIME type, so an uploaded `text/html`/SVG is same-origin script execution.
3. **High:** list caps are silent (500 deals, 300 tasks, 200 companies), so records simply disappear from the UI.
4. **High:** "Delete all workspace data" clears D1 but never deletes R2 objects.
5. The roadmap's premise ("Freebuff sign-in + owner_sub") is stale; `owner_sub` survives only as a fixed workspace key.

## Blocked / outstanding before Step 2 can be considered fully satisfied

- Query-plan evidence at realistic volume.
- A runnable test command (Bun unusable here; needs either a working Bun or a Node-based runner).

## Risks

- The ledger's `[?]` items are suspicions, not verified defects.
- Any commercial use before B-01/B-02 are fixed is unsafe.

## Next step (awaiting permission)

Prompt 1, Step 2 — versioned migrations: `migrations/0001_baseline.sql`, `schema_migrations`, a `migrate` script for local/remote D1, removal of request-time `ensureSchema()`, and a 503 `migration_required` path.
