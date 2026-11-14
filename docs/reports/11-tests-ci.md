# Report 11 — Tests and CI (Master Prompt 1, Step 10)

Date: 2026-11-14 · Status: **done** — `npm test` runs **54/54** green on this machine, plus CI.

## What the step asked for

> Expand tests to cover: authentication states, CRUD for all records, relationship validation, file upload/download rules, validation boundaries, pagination/sort/filter correctness, concurrent ordering, and a migration test on a seeded copy. Add a CI workflow: typecheck, build, tests, vulnerability scan.
>
> Constraint from the request: `bun test` does not run on this Windows machine — use a runner that works here and prove the suite runs.

## Runner

`bun test` was the only test command in `package.json` and it cannot start on this machine. It is replaced by **`node:test`** (Node 24, no new dependency):

`scripts/test.mjs` → migrate local D1 → start `vite` (Worker + bindings) on `127.0.0.1:5299` → `node --test --test-concurrency=1 tests/*.test.mjs` → stop the server tree → forward the exit code.

```
$ npm test
▶ applying migrations to the local database
Schema up to date (5 migration(s), local).
▶ starting dev server on http://127.0.0.1:5299
▶ running node --test
ℹ tests 54   ℹ pass 54   ℹ fail 0   ℹ duration_ms 97249
✔ all tests passed
EXIT:0
```

`npm run test:unit` runs only the migration file, with no server.

## Pass / fail — 54 tests, 8 files

| File | Tests | Covers | Result |
| --- | --- | --- | --- |
| `tests/auth.test.mjs` | 7 | one owner, `private, no-store`, missing/foreign/`null` Origin → 403, public health, 404 `not_found`, security headers, no CORS grant, same-origin mutation | **7/7 PASS** |
| `tests/crud.test.mjs` | 7 | create→read→list→update→delete for companies, contacts, deals, tasks, activities; idempotent deletes | **7/7 PASS** |
| `tests/relationships.test.mjs` | 5 | contact delete unlinks deals and tasks; company delete unlinks contacts/deals; cross-company isolation; task survives deal delete | **5/5 PASS** |
| `tests/uploads.test.mjs` | 8 | PNG magic bytes, HTML-as-PNG refusal, CSV sniffed + attachment, unsupported type, missing target, 10 MB → 413, avatar image-only + replacement, delete | **8/8 PASS** |
| `tests/validation.test.mjs` | 10 | required fields, length caps, email/enum/date, numeric bounds, malformed JSON → 400, mass assignment, PATCH merge semantics, idempotency replay, bad key, boundary values | **10/10 PASS** |
| `tests/pagination.test.mjs` | 7 | window + total + hasMore, `pageSize` cap at 100, negative page, page past the end, sort/filter/search, LIKE-wildcard stripping, board slice, stage cursor | **7/7 PASS** |
| `tests/ordering.test.mjs` | 7 | server-owned positions, move honouring neighbours, stale version → 409 without a write, invalid neighbour → 409, cross-stage move, two simultaneous moves (one 200, one 409), gap rebalancing with unique positions | **7/7 PASS** |
| `tests/migration.test.mjs` | 4 | unique ordered versions, fresh DB applies 1–5 with all tables/indexes, re-run is a no-op, seeded row survives | **4/4 PASS** |

Fixtures use unique markers and delete themselves in `after()`; nothing is left behind in the local database.

## Bugs the suite found (all fixed)

1. **Required text fields were accepted as empty.** `parseCompany`, `parseDeal`, `parseTask` and `parseActivity` only flagged a *present-but-empty* value; a missing key fell through, so `POST /api/companies {}` created a nameless company with **201**. The parsers now set `Required.` when the key is absent in create mode. Caught by `validation.test.mjs`.
2. **Concurrent deal moves could both succeed.** The version check was a `SELECT` followed by an `UPDATE … WHERE owner_sub = ? AND id = ?` **without** a version condition, so two requests that read the same version could both write (the test observed `200, 200`). The `UPDATE` now carries `AND version = ?` and a zero-change result returns `409 stale_write`. Caught by the simultaneous-moves test, which is the exact scenario Step 5 claimed to cover.
3. **The dev server added CORS headers that production never sends.** Vite's dev CORS echoed the request `Origin` back as `Access-Control-Allow-Origin`, which would have hidden a real CORS regression. `server.cors: false` in `vite.config.ts` makes dev match the Worker; the assertion is now strict.

Test-side fixes: workspace rename is `PATCH`, a neighbour conflict is `409 invalid_neighbour` (not 400), and a stale version must be a *valid* non-negative number (version 0 minus 1 is a validation error, not a stale write).

## CI

`.github/workflows/ci.yml` replaces `security.yml` and runs on push to `main` and on every pull request:

```
bun install --frozen-lockfile → npm run typecheck → npm run build → npm test → npm run audit
```

## Regressions

`tsc --noEmit` 0, `vite build` 0, `security-check` 21/21, `api-contract` 17/17, `kanban-concurrency` 25/25, `ui-states-check` 55/55, `observability-check` 19/19.

## Limitations

- **No browser/E2E layer.** Everything is HTTP-level; the UI is checked by `ui-states-check.mjs` (source-level) only.
- **No coverage measurement** — no threshold, so a route could still be untested without anyone noticing.
- **Serial execution and a shared local database.** Tests are order-independent but not parallel-safe; `--test-concurrency=1` is required.
- **Slow migration tests** (~55 s of the ~97 s run) because every `wrangler d1` call spawns a process.
- **The workflow itself has not run on GitHub** — it was written here and its commands were each executed locally.
- **No load or performance tests**; concurrency is covered only by the two-request race.

## Next step (awaiting permission)

Prompt 1 is complete after this step; the next item is Master Prompt 2 (accounts), unless you would rather start with a different prompt.
