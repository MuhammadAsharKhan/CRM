# Report 17 — assignment UI, attribution in timelines, and one bulk-assign helper (Step 5 completion)

Date: 2026-11-14 · Status: **done, not visually verified** — the missing half of Step 5 is implemented: detail views and timelines show assignees and attribution, the pickers write through the existing PATCH, contacts and the deals list have bulk assign, and the duplicated `/assign` handlers now share one helper. Checks: typecheck 0 errors, build PASS, **82/82 tests**.

## 1. What the UI now shows

| Surface | Added |
| --- | --- |
| Contact detail | Assignee picker in the Details panel; `Assigned to … · Added by … · Updated by …`; the actor's name on every activity row |
| Company detail | Assignee picker and attribution under the header meta line; timeline names the actor |
| Deal drawer | Assignee picker below the stage switcher; attribution line; timeline names the actor |
| Contacts list | Row + select-all checkboxes and a bulk-assign bar (`Assign to…` / `Unassigned`) |
| Deals list view | Same selection + bulk-assign bar |
| Every timeline | `by <member name>` beside the activity kind, resolved through the new members endpoint |

Assignment is a single write path: the pickers PATCH `assigneeId` on the record (validated server-side as an active member); only bulk changes call `/assign`. The bulk bar clears its selection after a successful assign and shows the API error inline.

## 2. New endpoint and the folded helper

- **`GET /api/members`** (`src/worker/routes/members.ts`): active members only, `{ id, name, role, isYou }` for everyone who can view the workspace — email only for owner/admin, because the picker and attribution need names, not addresses.
- **`src/worker/routes/assign.ts`**: `bulkAssign(c, table)` now owns the whole flow (bounds, `invalid_assignee`, per-row `forbidRecord`, workspace-scoped UPDATE, and the deals-only `version` bump). `contacts.post('/assign')` and `deals.post('/assign')` are one-line wrappers, so the two copies can no longer drift.

## 3. Checks actually run

| Check | Command | Result |
| --- | --- | --- |
| Typecheck | `npx tsc --noEmit` | **0 errors** |
| Build | `npm run build` | **PASS** |
| Full suite | `npm test` | **82/82 PASS** (81 → 82: the members-endpoint test) |
| Focused | `node --test tests/assignees.test.mjs` | 7/7, including the refactored bulk assign on contacts *and* deals |

`tests/assignees.test.mjs` gained a test for the endpoint: active members only (a deactivated user is excluded), `isYou` flags the caller, owner/admin receive emails, plain members and viewers receive names without emails. The existing bulk-assign test exercises both tables through the shared helper.

## 4. Pass / fail by requirement

| Requirement | Result |
| --- | --- |
| Assignee + attribution in contact detail | **PASS** (code + types; not rendered) |
| Assignee + attribution in company detail | **PASS** (code + types; not rendered) |
| Assignee + attribution in deal detail | **PASS** (code + types; not rendered) |
| Attribution in timelines | **PASS** (actor names on every activity; not rendered) |
| Assignee picker | **PASS** (one per detail surface; writes through PATCH, server-validated) |
| Bulk-assign control | **PASS** (contacts + deals list, with select-all and clear) |
| Duplicated handlers folded into one helper | **PASS** (both routes are one line over `bulkAssign`) |
| Rendered / visually verified | **NOT DONE** — no browser or screenshot was taken, so layout, spacing and the picker's disabled/loading states are unverified |

## 5. Known gaps

- **No visual check.** The app builds and typechecks, but nobody has looked at these screens; treat the visual result as unconfirmed until someone opens a contact, a company, the deal drawer and both lists.
- **No assignment on the Kanban board or inside the create/edit forms.** Cards show the value and contact but not the assignee, and the contact/deal/task forms do not have an assignee field — assignment happens from the detail surface or the bulk bar.
- **`record_visibility = 'assigned'` read scoping** is still not applied to SQL (unchanged from the previous report); the permission function supports it and is unit-tested.
- **Members endpoint is read-only and minimal** by design; team management, invitations, role changes and audit stay in Steps 6–7.
- `bun test` remains unusable on this machine.

## 6. Files changed

`src/app/components/assignee.tsx` (new: `AssigneePicker`, `Attribution`, `BulkAssignBar`, `useMemberNames`), `src/app/lib/api.ts` (`useMembers`, `useSetAssignee`, `useBulkAssign`, `Member`), `src/app/components/records.tsx` (actor names), `src/app/pages/{ContactDetail,CompanyDetail,Deals,Contacts}.tsx`, `src/worker/routes/members.ts` (new), `src/worker/routes/assign.ts` (new shared helper), `src/worker/routes/{contacts,deals}.ts` (thin wrappers), `src/worker/index.ts` (mount), `src/shared/types.ts` (`Activity.actorId`), `tests/assignees.test.mjs`, `docs/decisions.md` (D-018), `documentation.md` (§7 endpoint + assignment UI, §12 tests), this report.

## Next step (awaiting permission)

Prompt 2, Step 6 — team management API and UI: member list with emails/status, invite with a single-use expiring link, resend/revoke, role changes with last-owner protection, deactivate/remove, and profile/preferences.
