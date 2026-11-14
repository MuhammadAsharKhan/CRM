# CRM Master Prompts — Implementation Pack

Four sequential prompts that implement everything in `update.md`. Paste the **Shared Preamble** plus one prompt into your coding agent (Claude Code, Cursor, etc.) per session, on its own git branch.

## How to use

| # | Prompt | update.md coverage | Depends on |
| --- | --- | --- | --- |
| 1 | Audit, Baseline & Platform Foundation | A10–A11, F1, F4 (partial), F5, H1, Sprint 1 | none |
| 2 | Multi-User Workspaces, Roles & Attribution | Part C, A10 team items, owner/assignee fields in A2–A6 | Prompt 1 |
| 3 | Customer-Facing Product Features | A1–A9, Part D, Part G | Prompts 1–2 |
| 4 | Managed-Service Platform, Operations & Control Plane | Part B3, E, F2–F4, H3–H4, Part I, Phases 3–4 | Prompts 1–3 |

Run them in order. Between prompts: review the diff, run typecheck, build and tests, merge, and tick the checkboxes in `update.md`.

**Discrepancy to resolve first.** `documentation.md` says the CRM has *no authentication* (a fixed `local-user` owner), while `update.md` says it has *Freebuff sign-in* and `owner_sub` scoping. Prompt 1 makes the agent check the real code and report which is true before anything else is built.

---

## Shared Preamble (paste at the top of every prompt)

```text
You are a senior full-stack engineer working in my existing CRM repository (React 19 SPA, React Router, Tailwind 4, TanStack Query 5, Hono API on a Cloudflare Worker, D1, R2, TypeScript strict). The roadmap is update.md and the current-feature documentation is documentation.md (both in the repo root or docs/).

NON-NEGOTIABLE RULES
1. Read the source before changing anything. If the docs and the code disagree, trust the code and report the discrepancy in your final report.
2. Preserve every existing feature (all [x] items in update.md Part A) unless I explicitly approve replacing it.
3. Work on a dedicated branch in small commits. After each logical step run typecheck, build and tests; fix failures before continuing.
4. Never claim a bug is fixed or a feature is done without a passing test or a documented reproduction. Mark uncertain items [?] in update.md instead of [x].
5. Security is server-enforced. Never trust a client-supplied workspace id, owner id, role, or billing field. Use parameterised SQL and shared validation schemas on every write.
6. Never log secrets, tokens, or raw file contents. Never copy customer records into any vendor or control-plane store.
7. Do not make permanent architecture decisions silently: record each in docs/decisions.md (decision, options, reason, date).
8. Do not build speculative features. Anything marked optional or 'only after customer validation' in update.md is scaffolded behind a feature flag (default OFF) or documented only.
9. Ask me a question only when blocked by a product decision. Otherwise choose the simplest option, record the assumption, and continue.
10. Every database change is a versioned migration with a backup step, a verification query, and a documented forward-fix/rollback plan.
11. When finished, update the checkboxes in update.md (link PR, migration, and test names) and give a final report: what changed, files touched, migrations added, tests run with results, open [?] items, risks, and rollback notes.
```

---

## Master Prompt 1 — Audit, Baseline & Platform Foundation

```text
[PASTE SHARED PREAMBLE HERE]

GOAL
Make the single-workspace CRM safe to build on: audit it, establish baselines, replace request-time schema creation with versioned migrations, remove scaling limits, and harden the platform. Do NOT add team/workspace features yet (that is Prompt 2).

STEP 1 — AUDIT AND BASELINE
- Read all Worker routes, db.ts, auth/middleware, file routes, seed, shared types, and frontend api hooks.
- Determine the real authentication model (Freebuff sign-in + owner_sub vs. fixed local-user) and document it in docs/auth-reality.md, including the loopback dev fallback and fail-closed behaviour.
- Create docs/bug-ledger.md with columns: ID, severity, route/component, reproduction steps, proposed fix, regression test. Only list issues you can reproduce or point to in code; label suspicions as [?].
- Run typecheck, build, and the existing tests; save results to docs/baseline.md.
- List every hard-coded limit (deals max 500, tasks max 300, search 5 per type, companies unpaginated, contacts 25/page) in docs/limits.md.
- Using EXPLAIN QUERY PLAN against seeded realistic data (e.g. 50k contacts, 10k companies, 20k deals, 50k tasks, 200k activities), record plans for the contacts, companies, deals, tasks, search, and overview queries. Flag full scans.

STEP 2 — VERSIONED MIGRATIONS
- Create migrations/0001_baseline.sql that reproduces the current schema exactly and is safe on already-provisioned databases.
- Add a schema_migrations table and a migration runner (npm script: migrate, supporting local and remote D1).
- Remove ensureSchema() from the request path. At runtime only check that the schema version is >= the version the code requires; otherwise return 503 migration_required (the UI shows a clear message).
- Document the deploy order: backup, migrate, deploy, smoke test, and the rollback / forward-fix policy.

STEP 3 — INDEXES AND INTEGRITY
- Add the missing indexes (at minimum tasks by owner + done_at + due_at, plus any the query plans justify). Include before/after plans in the PR notes.
- Add foreign keys where D1 supports them, with ON DELETE behaviour that matches current delete semantics (contact delete nulls deals/tasks links and removes activities and files; company delete nulls references; deal delete removes activities/files and nulls task links). If FKs cannot be added to existing tables without a rebuild, write a safe table-rebuild migration, or keep application-level cascades and add tests and orphan-detection queries instead. Record the choice.

STEP 4 — PAGINATION AND BOUNDS
- Add server-side pagination, sorting, and filtering for companies, tasks, activities (timelines), and global search (with a 'view all' results mode).
- Replace the deals 500 cap with per-stage cursor loading (Kanban shows a 'load more' per column; list view paginates).
- Enforce a maximum page size on every list endpoint and bound the dashboard/report queries.

STEP 5 — SAFE KANBAN ORDERING
- Make position updates concurrency-aware: server computes the position between neighbours, rebalances when gaps get too small, and rejects or merges stale writes (use updated_at or a version column).
- Add tests simulating simultaneous moves in the same stage and across stages.

STEP 6 — VALIDATION AND ERRORS
- Put request/response schemas in src/shared and use them in both the Worker and the app.
- Standardise error responses with stable codes (keep the client working; keep generic 500s with no SQL/stack traces).
- Prevent mass assignment of protected fields (owner/workspace ids, role, billing). Add idempotency-key support for retryable POST endpoints (needed later for imports and webhooks).

STEP 7 — SECURITY HARDENING
- Review same-origin checks, cookies, CORS, CSP, and security headers; fix gaps.
- Add rate limiting for sign-in, mutations, search, uploads, and expensive reports using a mechanism that works on Cloudflare (record the choice in docs/decisions.md).
- Files: enforce size limits server-side, validate MIME by magic bytes (not filename or browser MIME), generate keys server-side only, keep nosniff and safe Content-Disposition. Document the malware-scanning decision (implement, or record an explicit risk-based alternative).
- Add a dependency/vulnerability scan script and wire it into CI. Write docs/threat-model.md and docs/incident-response.md (credential compromise, accidental deletion, corrupted migration, provider outage).

STEP 8 — OBSERVABILITY
- Structured JSON logs with requestId and instanceId, with redaction of tokens, emails in error text, and file contents.
- Add frontend and backend error-reporting hooks (provider-agnostic interface).
- Extend GET /api/health to include app version, schema version, and DB/storage binding status, with no customer data.

STEP 9 — FRONTEND FOUNDATION
- Lazy-load heavy routes to fix the ~583 kB bundle warning.
- Add loading, empty, error, and no-permission states to every dashboard widget and list page (reusing ui.tsx primitives).

STEP 10 — TESTS AND CI
- Expand tests to cover: authentication states, CRUD for all records, relationship validation, file upload/download rules, validation boundaries, pagination/sort/filter correctness, concurrent ordering, and a migration test on a seeded copy.
- Add a CI workflow: typecheck, build, tests, vulnerability scan.

ACCEPTANCE CRITERIA
- No request creates or alters tables; migrations are the only schema path and run cleanly on a fresh DB and on a copy of an existing one.
- No list endpoint is unbounded or silently truncated; all existing screens still work.
- Query plans for hot paths use indexes; evidence saved.
- All new behaviour has tests; CI is green.
- docs/ contains: bug-ledger, baseline, limits, auth-reality, threat-model, incident-response, decisions.
```

---

## Master Prompt 2 — Multi-User Workspaces, Roles & Attribution

```text
[PASTE SHARED PREAMBLE HERE]

PREREQUISITE
Prompt 1 is merged: versioned migrations exist, pagination is in place, and tests/CI run. If not, stop and tell me.

GOAL
Convert the CRM from one-workspace-per-user (owner_sub) into a multi-user, workspace-based product with server-enforced roles, assignees, attribution, and an audit trail, without losing any existing data or files.

STEP 1 — DESIGN FIRST
Write docs/multiuser-design.md containing: the new schema, the active-workspace resolution rule, the permission matrix (resource x action: view, create, update, delete, export, assign, manage settings, for owner / admin / member / optional viewer), the migration and verification plan, and the rollback plan. Then implement it. Do not reuse patterns from the separate People Workspace app unless they fit this stack.

STEP 2 — MIGRATION FROM owner_sub (versioned, staged, reversible until verified)
- Back up D1 and list R2 objects first (script + documented procedure).
- Migration A: create workspaces, memberships (workspace_id, user_id, role, status), users/profiles (id, name, email, active), invitations (hashed single-use token, role, expiry, status), audit_events, and an owner_sub-to-workspace mapping table.
- Create one workspace per existing owner_sub and an owner membership for each; preserve the workspace name and seeded_at.
- Migration B: add workspace_id to every workspace-owned table (companies, contacts, deals, activities, tasks, files), backfill from the mapping, add composite indexes (workspace_id first), and add NOT NULL / relationship constraints where supported. Keep owner_sub until production verification.
- Verification script: compares row counts, file counts, relationship integrity, and dashboard totals before vs. after; fails loudly on any mismatch.
- Files: existing R2 keys keep working (always look up the row, never accept a key from the client). New uploads use workspace-scoped keys. Do not rename existing objects unless a verified copy-then-switch process is documented.
- Only after verification and my confirmation: a later migration removes obsolete owner_sub assumptions.

STEP 3 — ACTIVE-WORKSPACE RESOLUTION
- Resolve the workspace server-side from the authenticated user's active membership. Never accept an arbitrary workspace_id from the client; if a header or param is supported for multi-workspace users, verify membership.
- Support one workspace per user in v1. Add a switcher only if multi-workspace membership is enabled; record the decision.

STEP 4 — ROLES AND PERMISSIONS
- Implement a single permissions module and a requirePermission middleware used by every route. Roles: owner (billing/account + everything), admin (users, configuration, CRM data), member (CRM data per policy), viewer (read-only, behind a flag).
- Optional workspace setting for record visibility: all records vs. own/assigned only. Apply it consistently to lists, detail pages, search, dashboard, files, exports, and any background job.
- Validate that every cross-record link stays in one workspace (a deal cannot reference another workspace's contact or company).
- Guard rails: the last owner cannot be removed or demoted; role changes are audited; deactivated users lose access immediately.

STEP 5 — ASSIGNEES AND ATTRIBUTION
- Add owner/assignee to contacts, companies, deals, and tasks; created_by and updated_by on all records; actor on activities; creator on tasks.
- Add assignee filters (including 'mine' and 'unassigned') to lists, Kanban, and tasks; add bulk assign for contacts and deals.
- Show attribution in timelines and detail pages.

STEP 6 — TEAM MANAGEMENT UI AND API
- Settings > Team: member list, invite (single-use expiring link; email sending behind an interface that can be stubbed), resend, revoke, expiry handling, change role, deactivate, remove.
- User profile, active/inactive status, and stored notification preferences (delivery comes later).

STEP 7 — AUDIT LOG
- Record: invitations, role changes, removals, configuration updates, data deletion, workspace reset, and (once they exist) exports/imports. Include actor, action, target, timestamp, and non-sensitive metadata.
- Admin-only audit viewer with filters and pagination; define retention.
- Change history for important record fields (stage, owner, value, status) — keep it bounded and documented.

STEP 8 — DESTRUCTIVE ACTION SAFETY
- 'Restore sample data' and 'Delete all workspace data' become owner-only, require typed confirmation showing exactly what will be deleted, and are disabled when DEMO_MODE is off (production default: sample reset hidden and server-rejected).

STEP 9 — TESTS (must be table-driven)
- Role x resource x action matrix for every route, including files, search, overview, and exports.
- Cross-workspace attempts on every endpoint return 404/empty, never data or a distinguishable 403 leak.
- Invitation lifecycle (single-use, expiry, revoke, reuse attempts), last-owner protection, deactivated-user access, mass-assignment attempts on workspace_id/role.
- Migration test on a seeded legacy database, with the verification script asserting zero data loss.

ACCEPTANCE CRITERIA
- Two users in different workspaces can never see each other's data through any endpoint.
- Multiple users in one workspace work with correct role behaviour enforced on the server.
- Existing customers' data and files are intact after migration; verification output is saved.
- docs/multiuser-design.md matches what was built; update.md Part C boxes are ticked with evidence.
```

---

## Master Prompt 3 — Customer-Facing Product Features

```text
[PASTE SHARED PREAMBLE HERE]

PREREQUISITE
Prompts 1 and 2 are merged (migrations, pagination, workspaces, roles, audit log). If not, stop and tell me.

GOAL
Implement the customer-facing upgrades in update.md Parts A (unchecked items), D, and G, in the order below. Every feature must respect workspace scoping, the permission matrix, audit logging, pagination, and the shared validation schemas. Ship each module as its own branch/PR with tests.

MODULE A — WORKSPACE SETTINGS AND CONFIGURATION (A9, D1)
- workspace_settings: logo (safe image upload only), accent theme from a fixed set of design tokens (no arbitrary CSS/HTML), timezone, locale, currency, date format, default preferences.
- Apply timezone/currency/locale everywhere dates and money are rendered or aggregated.
- Feature flags per workspace (modules on/off), a plan/usage display (users, storage, records), data export request, account-closure request (creates a request record; never deletes data), and a configuration validation screen before changes go live.

MODULE B — PIPELINES AND DEALS (A4, D1)
- Tables for pipelines and stages: name, color, order, win probability, terminal type (won/lost). Migrate the six existing stages into a default pipeline without changing any deal's stage or history.
- Multiple pipelines per workspace; Kanban and list view per pipeline; admins configure stages.
- Required-field rules on transitions into selected stages (server-enforced and surfaced in the UI).
- Deal fields: expected close date, weighted value, lost reason, competitor, source. Forecast summary (weighted pipeline by month).
- Bulk stage/owner updates; stage history preserved and used by time-in-stage and conversion reports.

MODULE C — CUSTOM FIELDS, TAGS, SAVED VIEWS (A2–A5, D1)
- Admin-defined custom fields for contacts, companies, deals, and tasks: text, number, date, single/multi-select, boolean, URL. Validated server-side by type; stored in a queryable, indexed way (decide JSON column vs. EAV, record why).
- Tags (shared across record types per workspace) and saved filters/views per user or shared (admin).
- Filter, sort, and export by custom fields and tags.

MODULE D — CONTACTS AND COMPANIES (A2, A3)
- Contact source and campaign fields (add only the fields already justified in update.md B1/A2).
- Duplicate detection: contacts by email, phone, and name + company; companies by domain and name. Review and merge flow that re-links activities, files, deals, tasks, and tags; audited and undoable within a defined window or via a documented restore path.
- Archive state with retention policy (archive vs. permanent delete; owner/admin permission for permanent delete).
- Bulk actions: assign, update status, add tag, export, archive.
- Privacy workflow: per-contact data export and deletion request handling, with wording that does NOT claim legal compliance.

MODULE E — TASKS (A5)
- Assignee/creator, priority, description, due date with overdue state, reminders, recurring tasks (behind a flag), filters (assignee, due, priority, contact, company, deal), pagination, notification preferences, and any further indexes justified by query plans.
- Reminder delivery uses a scheduled job (Cron Trigger) with idempotency; email delivery sits behind a provider interface that can be stubbed until a provider is chosen.

MODULE F — TIMELINE (A6)
- Filters by type/actor/date, pagination, private vs. shared notes (behind a flag), edit/delete with audit semantics and retention. Do NOT build email/calendar sync.

MODULE G — FILES (A7)
- Per-workspace storage accounting and quotas (limits come from config), upload progress/retry/error states, deletion and retention behaviour, and a file-metadata export. Controlled file-archive export is built in Prompt 4.

MODULE H — IMPORT AND EXPORT (D2)
- CSV import for contacts, companies, and deals (with relationship mapping): upload, column mapping, dry-run preview, row-level validation, duplicate strategy (skip / update / create), commit in resumable chunks respecting D1 limits, idempotent re-run, downloadable failure CSV, audit event, and role/permission checks.
- CSV export for contacts, companies, deals, tasks, and activities, scoped by permission and visibility rules. Guard against CSV/formula injection in exported cells.
- Full workspace export in a documented format (a manifest plus per-entity CSV/JSON).

MODULE I — DASHBOARD AND REPORTING (A1, D3)
- Date-range controls (7d, 30d, quarter, year, custom), timezone- and currency-aware, role-aware widgets, bounded and indexed queries.
- Reports: pipeline and weighted pipeline, won revenue by period, conversion by stage, win/loss ratio, average deal size, time to close and time-in-stage, lead source, activity/follow-up completion, assignee performance (permission- and privacy-aware), exportable.
- Use ONE shared query layer for dashboard and reports. Add tests proving totals agree with source records and with each other.

MODULE J — SEARCH AND COMMAND PALETTE (A8)
- Permission-aware and visibility-aware results, 'view all' pages, keyboard accessibility, focus management, screen-reader labels. Evaluate FTS for D1; implement only if the query-plan evidence justifies it, and record the decision.

MODULE K — UX AND ACCESSIBILITY (Part G)
- Responsive layouts for every page (desktop/tablet/mobile), reuse of ui.tsx primitives, consistent loading/empty/success/error states, role-aware navigation, confirm dialogs that state the scope of deletion, first-run onboarding checklist, contextual help, WCAG-minded contrast and keyboard support.
- Add UI tests for core flows: sign-in/out, settings, invite/accept, records CRUD, Kanban drag/drop, upload/download, search, import/export, responsive and keyboard behaviour.

MODULE L — OPTIONAL MODULES (SCAFFOLD ONLY)
For D4 (automation), D5 (integrations, webhooks, API keys, lead-capture endpoint) and D6 (AI): create flags (default OFF) and docs/optional-modules.md describing the proposed design, security requirements from update.md (no arbitrary code or outbound URLs, scoped/rotating keys, idempotency, loop protection, permission checks, consent and data-disclosure for AI, no cross-customer context), and the customer-validation trigger for each. Do NOT implement them unless I explicitly ask for a specific module.

ACCEPTANCE CRITERIA
- Every module has tests, honours roles, workspace scoping, and visibility rules, and writes audit events where specified.
- Existing six-stage pipeline data, history, and dashboards are unchanged after the pipeline migration (verified).
- No screen shows a hard-truncated list; all aggregates agree across dashboard and reports.
- Nothing legal or compliance-related is claimed in the UI or docs.
```

---

## Master Prompt 4 — Managed-Service Platform, Operations & Control Plane

```text
[PASTE SHARED PREAMBLE HERE]

PREREQUISITE
Prompts 1–3 are merged. Steps 1–8 and 10 are in scope now. Step 9 (the Control Plane) is built ONLY if I confirm that at least two customer instances are already running from this codebase; otherwise skip it and report that you did.

GOAL
Make the CRM operable as a managed service: one shared codebase, one isolated deployment per customer (separate Worker, D1 database, and R2 bucket where the provider allows), repeatable provisioning, reliable backups, safe offboarding, and monitoring, plus the operational documents needed to onboard a paying customer.

STEP 1 — INSTANCE IDENTITY AND CONFIGURATION
- Add INSTANCE_ID, APP_VERSION, and SCHEMA_VERSION (build-time or var-based) exposed on GET /api/health and in logs.
- Define a validated, non-secret instance configuration (plan, limits for users/storage/upload size/automation, enabled feature flags, region note, support contact). Secrets live only in Cloudflare secrets.
- Configuration is versioned, validated before applying, and cannot weaken authentication or tenant isolation.

STEP 2 — USAGE ACCOUNTING AND LIMITS
- Compute users, storage bytes, file count, and record counts per instance. Enforce limits server-side with clear error codes and warning thresholds; show them in Settings > Plan and usage. Define what happens at the limit (block new uploads/invites, never block reads or exports).

STEP 3 — BACKUP AND RESTORE
- Scripts for D1 export and R2 object sync to an encrypted backup location, with retention and deletion policy.
- A restore script targeting a non-production environment, and a verification tool that confirms database rows and file objects restore together.
- Backup status (last successful backup, result) visible to admins and via a health field.
- docs/backup-restore.md with realistic RPO/RTO based on the actual infrastructure, a scheduled restore-test checklist, and runbooks for accidental deletion, corrupted migration, credential compromise, and provider outage.

STEP 4 — EXPORT, SUSPENSION, OFFBOARDING
- Controlled file-archive export (stream/chunk to respect Worker limits) completing the Prompt 3 workspace export.
- Suspension = read-only mode with a banner and full export still available. Reactivation. Decommission checklist. NOTHING deletes customer data automatically (including on failed payment); deletion requires an explicit, audited, confirmed operator action after retention requirements are met.

STEP 5 — REPEATABLE PROVISIONING AND RELEASES
- scripts/provision-instance: idempotent, with --dry-run; creates D1 and R2, generates a per-instance wrangler config from a template (no code forks), sets secrets, configures route/domain, runs migrations, creates the initial owner/admin, and seeds demo data only when DEMO_MODE is true.
- scripts/deploy and scripts/rollback with pre-deploy backup, migration compatibility check, and smoke tests (sign-in, create/read/update/delete a record, upload/download, search, export).
- Release channels (staging, canary, stable) and a release-notes template. CI release gate matching update.md H4: typecheck, build, unit/integration/E2E tests, migration tested on a production-like copy, backup done, tenant-isolation tests, rollback plan.

STEP 6 — HEALTH AND SIGNED HEARTBEAT
- Scheduled (Cron Trigger) heartbeat to a configurable control-plane URL, signed with a per-instance key (HMAC or Ed25519), containing only instance ID, timestamp, nonce, app/schema version, status, and aggregate counts of users/storage. Never include customer records, names, file contents, or tokens.
- Replay protection (timestamp window + nonce), key rotation support, maintenance-window flag to suppress alerts. Heartbeat failure must never affect CRM availability.

STEP 7 — MONITORING AND INCIDENTS
- Alert definitions (documented and, where the provider supports it, configured): failed health check, missed heartbeat, failed backup, failed migration or deploy, storage near quota, elevated error rate/latency.
- docs/ops/: severity levels, escalation steps, customer incident notification template, post-incident review template.

STEP 8 — TESTS AND E2E
- E2E script: clean install, first-customer setup, deploy to staging, migrate, smoke test, roll back, restore a backup into a test instance, simulate an offline instance and verify an alert path. Run a load test on realistic record and file counts and save results.

STEP 9 — CENTRAL CONTROL PLANE (ONLY IF CONFIRMED, see prerequisite)
Build a separate vendor-only app (own folder or repo, own wrangler config, own database). It stores operational metadata only.
- Vendor auth with MFA, separate from customer identities; operator roles (read-only vs. high-risk); least-privilege provider credentials; operator actions audited.
- Instance registry: customer/instance IDs, display name, contact metadata, URL, provider and resource identifiers (IDs only), app/schema version, environment (trial, production, staging, suspended, decommissioned), plan, renewal date, support owner, notes.
- Health dashboard from signed heartbeats and active health checks, with last-healthy time, maintenance windows, and alerting.
- Version and release management: available stable release, deployment history, canary rollout, compatibility check, rollback.
- Config and feature-flag management by reference (non-secret), versioned, validated, with who/when.
- Subscription and usage metadata (plan, status, renewal, user/storage/file counts, warning thresholds, grace and suspension workflow, manual override with reason). No payment-provider integration yet.
- Support operations: ticket references, severity and response targets, incident timeline, communication history. Vendor access to customer business records is DENIED by default; if ever required, a customer-approved, time-limited, reasoned, audited access flow.
- Remote actions limited to an explicit allowlist (deploy approved release, request health check, apply approved configuration, suspend/reactivate). No generic shell and no arbitrary SQL. Suspend, delete, restore, and production deploy require confirmation/approval.
- Tests proving: the control-plane schema has no customer-record fields; it cannot read an instance's CRM data; heartbeat signature, replay and tamper checks; operator audit coverage.

STEP 10 — OPERATIONS AND COMMERCIAL DOCUMENTS (docs/ops/)
Draft as editable templates; mark anything contractual or legal as 'REQUIRES LEGAL/ACCOUNTING REVIEW' and make no compliance, uptime, ROI, or security claims you cannot evidence:
- Customer onboarding checklist and acceptance checklist (update.md I2) and a handover/admin guide.
- Implementation-fee and monthly-retainer scope template: inclusions, exclusions, user/storage/file limits, what happens at limits, support channels, hours, severity response targets, included change allowance, separately quoted work, cancellation, suspension grace period, data export, and offboarding (B3).
- Privacy notice, data-hosting description, and subprocessor list templates (F3).
- Demo environment script with realistic fictional data and a workflow-focused demo script (I4).
- Infrastructure cost and gross-margin worksheet per customer, and a support-time tracking template (Phase 2).
- Discovery-interview guide and paid-pilot proposal template (B1, Phase 0). Do not invent customer evidence or case studies.

STEP 11 — READINESS REPORT
Produce docs/ops/readiness-report.md: each item of update.md 'Definition of ready for first paying customer' with status (done / partial / missing), evidence (test names, logs, doc links), and remaining risks. Do not mark an item done without evidence. State clearly that a green build and a demo are not proof of production readiness.

ACCEPTANCE CRITERIA
- A new instance can be provisioned, deployed, smoke-tested, backed up, restored, exported, suspended, and rolled back using documented scripts, without forking code.
- Heartbeats and health data contain no customer records; a missed heartbeat never degrades the CRM.
- No automated path deletes customer data.
- If built, the control plane is separate, holds metadata only, and is covered by the tests above.
- The readiness report is honest, evidence-based, and lists every gap.
```

---

## After all four prompts

- Run your own review of the readiness report; the agent cannot confirm business items (a signed pilot, legal review, a real restore test on production data).
- Do the non-code work in `update.md` Phase 0 (interviews and a paid pilot) in parallel; it decides whether the niche and the pricing are right.
