# Report 12 — Master Prompt 2, Step 1: multi-user design

Date: 2026-11-14 · Status: **done (design)** — `docs/multiuser-design.md` written and reviewed against the code. No application code changed in this step.

## Prerequisite check (prompt requires it)

| Requirement | Evidence | Result |
| --- | --- | --- |
| Versioned migrations exist | `migrations/0001…0005`, `scripts/migrate.mjs`, `SCHEMA_VERSION = 5` gate | **PASS** |
| Pagination in place | `src/shared/pagination.ts`, every list route windows + totals, `pagination.test.mjs` | **PASS** |
| Tests and CI run | `npm test` → 54/54, `.github/workflows/ci.yml` | **PASS** |

## Deliverable — `docs/multiuser-design.md` (3,368 words)

| Section the step requires | Where | Result |
| --- | --- | --- |
| New schema | §3 — `users`, `workspace_records`, `memberships`, `invitations`, `audit_events` with columns/indexes, plus the six attribution columns on existing tables | **PASS** |
| Active-workspace resolution rule | §4 — server-side from active membership; auto-provision on first sign-in; multi-membership deferred; client hints never trusted | **PASS** |
| Permission matrix (resource × action, 4 roles) | §5 — 18 resource rows × view/create/update/delete/assign/export/settings/members/audit/destructive, with guards (last owner, self-escalation, workspace-consistent links) | **PASS** |
| Migration + verification plan | §9 (A/B/C, gates, deploy order), §10 (six verification checks + evidence path) | **PASS** |
| Rollback plan | §11 — per-stage, with the explicit statement that Migration C has no in-place rollback | **PASS** |
| Implementation mapping | §15 — Steps 2–9 with what each produces | **PASS** |

Also covered because the prompt's later steps depend on them: assignees/attribution (§6), audit events and retention (§7), invitation lifecycle (§8), API/UI surface (§12), table-driven test plan (§13), risks (§14).

## Consistency checks run against the code

| Check | Command | Result |
| --- | --- | --- |
| Every existing table is accounted for in the design | `grep CREATE TABLE migrations/*.sql` → 9 tables; all referenced in the doc | **PASS** (9/9) |
| Endpoint inventory matches the design's API section | 35 route handlers across `src/worker/routes/*.ts`, all `owner_sub`-scoped today | **PASS** — listed as the re-scoping surface in §12 |
| Current tenancy reality is accurately described | `docs/auth-reality.md`, `src/worker/auth.ts` (`LOCAL_USER`, no sessions) | **PASS** — design states identity is the blocking prerequisite and does not pretend roles work today |
| File keys and R2 behaviour preserved | `src/worker/routes/files.ts` (`<owner>/<id>`, row lookup only) | **PASS** — §9 keeps keys untouched |
| Migration mechanics match `scripts/migrate.mjs` | version-from-filename, record-after-apply, re-runnable | **PASS** |
| Decision recorded | `docs/decisions.md` D-013 | **PASS** |

## Bugs / discrepancies found while writing the design

1. **The prompt assumes authentication that does not exist.** `requireUser` still attaches a hard-coded `LOCAL_USER`, so Steps 3–4 cannot be enforced until an identity source exists. The design makes this explicit, defines the `IdentityProvider` seam, and defers the provider choice instead of silently bolt-ing one on.
2. **`workspaces` cannot be renamed in place.** It is keyed by `owner_sub` and the live Worker queries it; a rename inside the first migration would break a running deployment. Migration A therefore creates `workspace_records` alongside it, and C renames only after a verified release.
3. **Doing Migration C while the old Worker is live is a self-inflicted outage.** Documented in §9's deploy order: additive migrations first, destructive one after the verifying release.

## Open decisions (blocking only Steps 3–4, not this one)

1. **Identity provider** — hosted OIDC (recommended), first-party email accounts, or single-seat demo?
2. **Member delete rights** — may a member delete anything they can see, or only records they created/are assigned?
3. **Invitation delivery** — copy-a-link in the UI for v1 (recommended) or block on a mail provider?
4. **Multiple workspaces per user** — keep v1 single (recommended, matches the prompt) or build the switcher now?

## Limitations

- This step is a document plus a decision record; **no runtime behaviour changed**, so there is nothing to test beyond the consistency checks above.
- The design's SQL sketches are illustrative; the real DDL is validated when Migrations A/B land (Step 2) and by the migration tests.
- `update.md` Part C checkboxes were deliberately **not** ticked — none of the features exist yet.

## Next step (awaiting permission)

Prompt 2, Step 2 — the backup script, Migration A/B (`0006`, `0007`) and the verification script, applied to the local database with zero data loss proven.
