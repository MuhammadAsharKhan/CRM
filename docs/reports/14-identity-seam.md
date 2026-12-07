# Report 14 — legacy migration test, first-use provisioning and the identity seam (Master Prompt 2, Step 3)

Date: 2026-11-14 · Status: **done** — `0006`/`0007` are now proved against a pre-migration database, first use provisions the workspace and owner membership, and every request runs inside a server-resolved workspace. Checks: typecheck 0 errors, build PASS, **64/64 tests**, verifier **25/25** on the live database.

## 1. Legacy migration test (`tests/migration-legacy.test.mjs`)

A real pre-migration database is built and upgraded, not simulated:

1. `migrate --to 5` on a throwaway `--persist-to` directory → `Applied 5 migration(s)`.
2. Seed two owners (`owner-a`, `owner-b`) with companies, contacts, open and won deals, activities and tasks — every link inside one owner, written the way today's build writes them (`owner_sub` only, no `workspace_id` column yet).
3. `verify-workspace-migration.mjs snapshot` → asserts the baseline has both owners, `owner-a.pipeline = 12000`, `owner-b.deals = 1`.
4. `migrate` → `Applied 2 migration(s); 7 total`.
5. `verify … verify --baseline` → exit 0, **no FAIL lines**, and the printed `n/n checks passed` must be equal (every check passed).
6. Direct SQL asserts: two `workspace_records` rows mapped to the two owners, each with exactly one company, and zero `workspace_id IS NULL` across deals/contacts/activities/tasks.
7. **Negative case in the same test:** one deal is forced to `workspace_id = NULL`; the verifier must exit **1** with a `FAIL … no NULL workspace_id` line. The verifier is proven to fail on a real regression, not only on a tampered baseline.

Result: **PASS**. Duration 86 s (was 236 s before the verifier was batched — see §5).

## 2. First install provisions, and the seed path cannot leave records unowned

`src/worker/tenancy.ts`:

- `provisionWorkspace(db, identity)` upserts the `users` row, inserts `workspace_records` (id `ws-` + hex of the user id, the same rule migration 0006 used), the legacy `workspaces` row and an `owner` membership, then seeds — and the seed writes `workspace_id`, `created_by`/`updated_by`, `actor_id` and `uploaded_by` on every row.
- `resolveWorkspace(db, identity)` reads the single active membership, adopts an existing workspace without reseeding (the upgrade path), and refuses a deactivated user with `AccessRevokedError`.
- Deterministic ids + `INSERT OR IGNORE` make provisioning idempotent, and a re-read of `seeded_at` stops a second seed on the same workspace.

Every create route now writes `workspace_id` and attribution from `c.get('workspace')`: companies, contacts, deals, tasks, activities, files (and their `created`/`stage`/`file` activities). Resetting or clearing data is scoped by `workspace_id OR owner_sub`, so neither table shape can be left behind.

Evidence — `tests/tenancy.test.mjs` (real SQLite via a D1 shim over `node:sqlite`, no wrangler, 0.2 s): 6/6 pass.

| Test | Assertion |
| --- | --- |
| first use provisions | 1 user, 1 `workspace_records` row, 1 active `owner` membership, legacy `workspaces` row present |
| seed path leaves nothing unowned | all six record tables: 0 NULL `workspace_id`, 0 rows pointing at another workspace, 0 NULL `created_by`/`updated_by`/`actor_id` |
| provisioning twice | same workspace id, sample data not duplicated, 1 membership |
| upgraded workspace | adopted by `legacy_owner_sub`, not reseeded, membership repaired |
| deactivated user | `resolveWorkspace` rejects with `AccessRevokedError` |

## 3. Step 3 — identity seam and `requireWorkspace`

| Piece | File | Behaviour |
| --- | --- | --- |
| `Identity`, `IdentityProvider`, `loopbackIdentity`, `identityProviderFor(env)` | `src/worker/identity.ts` | One seam; the provider returns `{ userId, email, name, picture }` or `null` |
| `requireUser` | `src/worker/auth.ts` | Resolves identity, `401 unauthenticated` when absent (no fallback), keeps the same-origin guard, sets `identity` + the legacy `user` shape |
| `requireWorkspace` | `src/worker/tenancy.ts` | Resolves once per request and exposes `{ id, name, role, seededAt }`; `403 access_revoked` for a deactivated user |
| Middleware chain | `src/worker/index.ts` | `requireUser → requireDb → requireWorkspace → rateLimit` |
| `GET /api/me` | `src/worker/routes/workspace.ts` | Reports `workspace: { id, name, role, seededAt }`; no longer creates anything |
| Rename | `src/worker/routes/workspace.ts` | Updates `workspace_records` and the legacy `workspaces` row |

`tests/workspace.test.mjs` (live Worker): `/me` reports an `ws-` id and `role: owner` with `private, no-store`; `X-Workspace-Id`, `X-Workspace`, `X-WorkspaceId` and `?workspaceId=`/`?workspace=` all return the same server-resolved workspace; a record created with a forged header is still listed and readable, i.e. the header cannot move it.

## 4. Checks actually run

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | **0 errors** |
| Build | `npm run build` | **PASS** |
| Full suite | `npm test` | **64/64 PASS** (was 54; +6 tenancy, +3 workspace, +1 legacy migration) |
| Live-database verification after the suite | `node scripts/verify-workspace-migration.mjs verify --baseline backups/verify-before.json` | **25/25 PASS** — totals unchanged, so the suite's own writes were cleaned up and every new row was owned |
| Legacy upgrade | `node --test tests/migration-legacy.test.mjs` | **PASS** incl. the negative case |

**Bug found and fixed during this step:** adding `workspace_id`/`actor_id` to the activity inserts left them one placeholder short (`VALUES (…, 'created', ?, …)`), so deal creation returned 500 and 18 tests failed. Fixed in `deals.ts`, `files.ts`, `activities.ts` and verified by re-running the whole suite. It is a good reminder that column lists and bind lists in raw SQL drift silently — Step 4 should add a test that creates one of every record type while asserting no NULL `workspace_id` in the response window.

## 5. Verifier change

The verifier made one wrangler call per metric (≈29 per run). Each check is now a single statement with subselects, so a full run is ~7 calls; `snapshot` is 3. The legacy test went from 236 s to 86 s, and the live-database run from ~20 s to a few seconds. Report paths are now overridable (`--report-dir`) so tests do not write into `docs/reports/verification`, and `--persist-to` lets it work on an isolated state directory.

## 6. Not done (deliberately)

- **No OIDC adapter.** `loopbackIdentity` is the only provider; the hosted-OIDC decision (D-014) needs provider credentials, which this step does not have. The seam, the `null → 401` path and the user row are ready for it.
- **Roles are resolved but not enforced.** `role` is on the context and in `/me`; the permission matrix, member deletes and `record_visibility` are Step 4.
- **Queries still filter on `owner_sub`.** Both keys are written, so Migration C can flip predicates without another backfill.
- **Provisioning is not transactional.** Two simultaneous first requests could both seed; the `seeded_at` re-read narrows the window but D1 has no cross-statement transaction here. Single-user v1 makes this unreachable in practice.
- **`401` is unreachable today** because the loopback adapter always resolves a user; the path is implemented and unit-covered only by inspection, not by an HTTP test.
- **No dev-server/UI smoke check** for this step (backend only), and `bun test` remains unusable on this machine.

## 7. Files changed

`src/worker/identity.ts` (new), `src/worker/tenancy.ts` (new), `src/worker/auth.ts`, `src/worker/env.ts`, `src/worker/index.ts`, `src/worker/seed.ts`, `src/worker/routes/{workspace,companies,contacts,deals,tasks,activities,files}.ts`, `src/shared/types.ts`, `src/shared/errors.ts`, `scripts/migrate.mjs` (`--to`), `scripts/verify-workspace-migration.mjs` (batched, `--persist-to`, `--report-dir`), `tests/{migration-legacy,tenancy,workspace}.test.mjs` (new), `tests/support/d1.mjs` (new), `package.json` unchanged, `docs/decisions.md` (D-015), `docs/auth-reality.md`, `documentation.md`, this report.

## Next step (awaiting permission)

Prompt 2, Step 4 — the permission module: `can()`/`requirePermission` for owner/admin/member/viewer, member delete limited to records they created or are assigned (D-014), foreign-workspace 404s, and the tests that prove both sides.
