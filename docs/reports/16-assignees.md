# Report 16 — member edit gating, assignees and attribution (Master Prompt 2, Step 5)

Date: 2026-11-14 · Status: **done** — member edits are gated to own/assigned records, assignees and attribution are stored and returned, filters and bulk assign work on every list, and cross-workspace links are refused. Checks: typecheck 0 errors, build PASS, **81/81 tests**.

`f03785f` was pushed first (`6fc1fbc..f03785f main -> main`).

## 1. Member edits gated (the explicit ask)

Every `PATCH` handler now reads the row and calls `forbidRecord(c, 'update', row)` before writing: contacts, companies, deals, tasks, plus the avatar `PUT` on a contact. A member touching someone else's record gets `403 forbidden` and nothing is written; the same `assignee_id`-or-`created_by` rule as deletes. Tests prove the 200 (own), 200 (assigned) and 403 (stranger, row unchanged) cases.

## 2. Assignees and attribution

| Change | Detail |
| --- | --- |
| Fields | `assigneeId`, `createdBy`, `updatedBy` on companies/contacts/deals/tasks; `actorId` on activities; `uploadedBy` on files — returned by every endpoint |
| Writes | `assigneeId` accepted on create and update of those four types; `updated_by` always from the session; `created_by` never from a payload |
| Validation | assignee must be an active member (`memberships.status = 'active'` and `users.status = 'active'`), else `400 invalid_assignee` with a field error |
| Filters | `assignee=mine\|unassigned\|<userId>` on contacts, companies, deals (board, column and list) and tasks |
| Bulk assign | `POST /api/contacts/assign`, `POST /api/deals/assign` — `{ ids, assigneeId }`, 1–200 ids, per-row permission check, workspace-scoped UPDATE, `{ ok, updated }` |
| Cross-workspace links | `hasForeignLink` on contact→company, deal→company/contact, task→contact/deal, activity links and file targets → `400 cross_workspace_link` |

## 3. Tests — 6 new, 81 total

`tests/assignees.test.mjs`, real Worker in-process:

| Test | Result |
| --- | --- |
| assignee stored on create, reported back with `createdBy`/`updatedBy`; PATCH changes `updatedBy` only | PASS |
| unknown/foreign assignee → `400 invalid_assignee`, nothing written (contact and deal) | PASS |
| `assignee=mine`, `unassigned`, `<userId>` filter contacts; deals board and tasks filter too | PASS |
| bulk assign contacts (2), clear with `null`, bulk assign one deal, 201 ids rejected | PASS |
| foreign company on create, on deal create and on PATCH → `400 cross_workspace_link`, row untouched | PASS |
| member: PATCH own 200, PATCH stranger 403 with the row unchanged, bulk assign of a stranger's record 403, assigned record 200 | PASS |

## 4. Checks actually run

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | **0 errors** |
| Build | `npm run build` | **PASS** |
| Full suite | `npm test` | **81/81 PASS** (75 → 81: +6 assignees) |

## 5. Not done (deliberately, and what it means)

- **UI attribution is not built.** The API returns assignees and attribution, but no screen shows them yet, and there is no assignee picker or bulk-assign control. This is the "show attribution in timelines and detail pages" half of Step 5 — it is not verified in a browser.
- **`record_visibility = 'assigned'` is not applied to reads yet.** `can()` supports it and it is unit-tested, but the SQL predicates for lists, detail, search, overview and files are still open (Step 4's visibility item). Until then an `assigned`-visibility workspace still shows members everything — the field defaults to `all`, so this is a gap, not a live misconfiguration.
- **No `assignee` filter or ordering on activities/timelines** (activities have an actor, not an assignee).
- **Step 6–7 items** (team UI, invitations, audit log, last-owner guard) remain untouched.
- **No browser/UI check** for this step (backend only); `bun test` remains unusable on this machine.

## 6. Files changed

`src/worker/assignment.ts` (new), `src/worker/permissions.ts` (unchanged API, used for edits), `src/worker/db.ts` (mappers), `src/worker/routes/{contacts,companies,deals,tasks,activities,files}.ts`, `src/shared/{types,schemas,errors}.ts`, `tests/assignees.test.mjs` (new), `docs/decisions.md` (D-017, D-016 note), `documentation.md` (§7 assignment/attribution + errors, §12 tests), this report.

## Next step (awaiting permission)

Prompt 2, Step 6 — team management API and UI: member list, invite/resend/revoke with single-use expiring tokens, role changes with last-owner protection, deactivate/remove, and the profile/preferences surface. Step 6 also needs the read-side visibility predicates to close the gap listed above.
