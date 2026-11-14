# Baseline — build, typecheck, tests, smoke

Captured: 2026-11-14 on Windows (Node v24.20.0, npm 12.0.2) in `D:\Projects\WORK\PROJECT\CRM`.

## Environment notes

- Bun cannot run on this machine: the npm-published binary exits with *"This version of ... bun.exe is not compatible with the version of Windows you're running."* (`npx bun test tests` installs bun@1.4.4 and fails).
- Dependencies were installed with `npm install --no-package-lock --no-audit --no-fund`; `bun.lock` is kept as-is.
- npm prints `Unknown user config` warnings for values containing NUL bytes. Cosmetic; npm output is treated as binary by grep as a result.

## Commands and results

| Command | Result | Notes |
| --- | --- | --- |
| `npx tsc --noEmit` | **PASS** (exit 0) | TypeScript strict, no errors |
| `npm run build` | **PASS** (exit 0) | `dist/client` + `dist/crm/index.js` (110.67 kB, gzip 27.88 kB); source maps stripped by `scripts/postbuild.mjs` |
| `bun test tests` | **BLOCKED** | Bun binary incompatible with this Windows build. `tests/auth.test.ts` exists but has never run here. |
| `grep -rniI freebuff` (excl. node_modules/dist/.wrangler) | 0 matches | confirms the SDK removal is complete |

### Bundle

- Largest client chunk: `dist/client/assets/index-*.js` **583.45 kB** (gzip 180.52 kB) — Vite warns above 500 kB. No route-level code splitting.

## Runtime smoke test (dev server, port 5280, killed afterwards)

| Check | Result |
| --- | --- |
| `GET /api/health` | 200 |
| `GET /api/me` | 200 → `{"user":{"sub":"local-user",...},"workspace":{...},"capabilities":{"database":true,"files":true}}` |
| `GET /api/overview` | 200 → real KPIs (`pipelineValue: 507800`, `openDeals: 12`, …) |
| `POST /api/workspace/reset` with no `Origin` | 403 |
| `POST /api/workspace/reset` with same `Origin` | 200 |
| `GET /` (SPA) | 200 |

Note: DNS/port 5173 was occupied by a different checkout's dev server during the first attempt, so results above come from an explicit `--port 5280`.

## What could NOT be measured (must not be reported as done)

1. **Query plans at volume.** ✅ Completed 2026-11-14 — results in `docs/query-plans.md`, measured against 50k contacts / 10k companies / 20k deals / 50k tasks / 200k activities with `ANALYZE`. Reproducible via `scripts/dev/seed-volume.sql` and `scripts/dev/query-plan-queries.sql`.
2. **Automated tests.** Blocked by Bun (see above). No test runner has executed in this repo on this machine.
3. **Load/latency numbers.** No benchmark exists.
4. **Migration rehearsal.** No migrations exist yet, so nothing to rehearse.

## Repeated baseline command set

```sh
npx tsc --noEmit
npm run build
# tests, once a runnable runner exists:
#   bun test tests
#   or a Node-compatible runner added later
```
