# Report 15 — permissions, member deletes and workspace ownership (Master Prompt 2, Step 4)

Date: 2026-11-14 · Status: **done** — `src/worker/permissions.ts` enforces the design matrix on every route, member deletes are limited to records they created or are assigned, and a new in-process harness proves both the HTTP answer and the stored row. Checks: typecheck 0 errors, build PASS, **75/75 tests**.

`6fc1fbc` was pushed to `origin/main` first (`04673a4..6fc1fbc main -> main`).

## 1. Permission module

| Piece | Behaviour |
| --- | --- |
| `Action` | `view`, `create`, `update`, `delete`, `assign`, `export`, `manage_settings`, `manage_members`, `manage_audit`, `destructive` — the design's §5 vocabulary |
| `MATRIX` / `can(role, action, ctx)` | owner and admin: everything except `destructive` (admin); member: view/create/update/delete/assign; viewer: view only |
| Ownership narrowing | `can()` returns the stricter answer for member/viewer `view`/`update`/`delete` **only when** `{ isSelf, isAssigned }` is supplied, so "may this role delete?" and "may this person delete this row?" share one function |
| `ownershipOf(row, userId)` | `created_by` ?? `uploaded_by` ?? `actor_id` counts as creation; `assignee_id` as assignment |
| `canDeleteRecord` / `canUpdateRecord` | record-level helpers used by the tests and available to Step 5 |
| `forbidUnless(c, action, ctx)` / `forbidRecord(c, action, row)` | ready 403 responses with per-action messages |
| `requirePermission` | mounted in `src/worker/index.ts` as `requireUser → requireDb → requireWorkspace → requirePermission → rateLimit`; HTTP method picks the action |

Wired into the routes:

- **Delete guards** in `contacts`, `companies`, `deals`, `tasks`, `activities`, `files`: the row is read first, `forbidRecord(c, 'delete', row)` answers `403 forbidden`, the row and its R2 object are untouched. Missing rows keep their existing idempotent behaviour.
- **Destructive** in `routes/workspace.ts`: `POST /workspace/reset` and `DELETE /workspace/data` require `destructive`, which only `owner` holds.
- **Viewer** cannot POST/PATCH/PUT/DELETE anywhere, because the middleware refuses `create`/`update`/`delete` before any handler runs.

## 2. Tests

`tests/permissions.test.mjs` — the full matrix, not a sample:

- all **40 role/action pairs** asserted against a transcription of the design table;
- unknown role (`intern`) denied for all 10 actions;
- member delete/update owned vs assigned vs someone else's vs unattributed (`created_by: null` → denied);
- owner/admin may delete a stranger's record, viewer may not;
- `uploaded_by` and `actor_id` count as ownership;
- `assigned` visibility hides other people's records from member **and** viewer, keeps them for owner.

`tests/ownership.test.mjs` — the real Worker, bundled and run in-process against SQLite (`tests/support/worker.mjs`), so roles can be switched in the database mid-test:

| Test | Result |
| --- | --- |
| **One of every record type** (company, contact, deal, task, activity, PNG upload) → 201 each; then every one of the six tables has **0 NULL `workspace_id`**, 0 rows in another workspace, 0 NULL `created_by`/`updated_by`/`actor_id`/`uploaded_by`; seeded rows are owned too | PASS |
| Member: deletes own (201 → 200), deletes assigned (scoped by `assignee_id`), **403 on someone else's with the row still present** | PASS |
| Member: 403 deleting another owner's company, deal, task and file — and the R2 object is still in the bucket | PASS |
| Admin and owner may delete a stranger's record | PASS |
| Viewer: GET 200, POST 403; admin reset/clear-data 403; owner reset 200 | PASS |

The requested "one of every record type" test lives in `tests/ownership.test.mjs` (first test) and asserts ownership for all six tables, including the seeded sample data, not just the rows it creates.

## 3. Checks actually run

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | **0 errors** |
| Build | `npm run build` | **PASS** |
| Full suite | `npm test` | **75/75 PASS** (64 → 75: +6 permissions, +5 ownership) |
| Focused run of the new tests | `node --test tests/permissions.test.mjs tests/ownership.test.mjs` | 11/11 |

**Bug found and fixed during the step:** `can()` returned early for every non-member role, so a **viewer** in an `assigned`-visibility workspace would have passed the ownership narrowing. The matrix test caught it (`viewer/view/assigned` expected `false`, got `true`); the early return now excludes only owner and admin. Second, smaller fix: the test-only D1 shim's `batch()` returned `run()` results instead of `{ results }`, which made `GET /contacts` 500 in the harness — fixed in `tests/support/d1.mjs`, not by changing production code.

## 4. Not done (deliberately)

- **No role-management UI or API** — roles exist in the table and are enforced, but nothing can change them yet (invitations are Step 7).
- **`assign` has no route** — the matrix decides it, the assignee plumbing is Step 6.
- **Read scoping for `assigned` visibility** — `can()` supports it and is tested, but the SQL predicates are Step 5.
- **Cross-workspace 404s** — queries still filter `owner_sub`; a foreign workspace id is already unreachable via the client (the workspace is server-resolved), and Migration C swaps the predicate.
- **Update ownership** — `PATCH` is gated by role but not yet by ownership; the design's "member edits own/assigned" lands with the assignee work.
- **No browser/UI check** for this step (backend only).
- `bun test` remains unusable on this machine; the app suite runs on `node:test`.

## 5. Files changed

`src/worker/permissions.ts` (new), `src/worker/index.ts`, `src/worker/routes/workspace.ts`, `src/worker/routes/{contacts,companies,deals,tasks,activities,files}.ts`, `tests/permissions.test.mjs` (new), `tests/ownership.test.mjs` (new), `tests/support/worker.mjs` (new), `tests/support/d1.mjs` (batch shape), `docs/decisions.md` (D-016), `documentation.md` (§7 permissions, §12 tests), this report.

## Next step (awaiting permission)

Prompt 2, Step 5 — assignees and visibility: `assignee=`, bulk assign, `record_visibility = 'assigned'` SQL predicates for members/viewers, `updated_by` from the session, and the cross-workspace link guard (`400 cross_workspace_link`).
