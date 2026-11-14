# CRM — Product Upgrade & Implementation Roadmap

> **Purpose:** This is the working implementation plan for turning the existing CRM into a managed CRM product that can be configured and operated for multiple paying businesses. It combines the current CRM feature documentation with the proposed business model and the architectural lessons from the separate People Workspace project.
>
> **Product direction:** Start as a **managed CRM service**: one-time implementation/setup fee + a clearly scoped monthly service/maintenance retainer. Keep one shared codebase, deploy isolated customer instances, and build a central control plane only after the first few customers validate the offer.
>
> **Important scope distinction:** The CRM and People Workspace are separate applications. People Workspace currently documents one company per installation and a vendor Superadmin console, but it explicitly does not yet provide cross-installation company management or billing. Use it as an architectural reference, not as proof that the CRM control plane already exists.

---

## 0. How to use this file

- `[x]` = documented as existing in the current CRM. It is not an independent code audit or guarantee that every implementation is defect-free.
- `[ ]` = planned work.
- `[?]` = needs source-code review, testing, or a product decision before marking complete.
- Work from top to bottom by priority. Do not build every future feature before validating a paying customer.
- Keep this file updated as features are implemented. Link pull requests, migrations, test reports, and deployment notes under the relevant item.

### Product principles

1. **Sell an outcome, not a feature checklist.** Customers are buying a CRM configured around their workflow, data migration, onboarding, reliable hosting, support, and ongoing maintenance.
2. **Start with one niche.** The first proposed niche is small digital/marketing/web agencies. Validate the niche through customer conversations before making it a permanent product decision.
3. **One codebase, controlled configuration.** Do not maintain a separate code fork for every customer. Customer-specific differences should be settings, feature flags, branding, pipeline configuration, and approved extensions.
4. **Isolate customer data.** The initial managed-service model should use a separate deployed instance and database/storage for each customer where the hosting platform and cost model make that practical.
5. **Central management must not mean central access to private records.** The control plane should manage operational metadata. It should not copy customer contacts, deals, notes, payroll, or uploaded documents into a vendor database.
6. **Reliability before AI.** Backups, access control, monitoring, migrations, export, and support are more important than adding a chatbot.
7. **Do not promise unlimited work.** Define hosting, support hours, response targets, included changes, storage, users, and overage/project rates in every customer agreement.

---

# Part A — Existing CRM feature inventory

These features are documented in the current CRM project. Preserve them unless a deliberate product decision replaces them.

## A1. Overview dashboard

- [x] Pipeline value KPI.
- [x] Won revenue this month compared with the previous month.
- [x] Open deals KPI.
- [x] New contacts in the last 30 days KPI.
- [x] Tasks due in the next 24 hours KPI.
- [x] Six-month won-revenue bar chart.
- [x] Per-stage deal totals.
- [x] Recent activity feed.
- [x] Upcoming tasks list.
- [ ] Add dashboard date range controls (7 days, 30 days, quarter, year, custom range).
- [ ] Add workspace timezone and currency-aware display.
- [ ] Add role-aware dashboard widgets when team roles are introduced.
- [ ] Ensure dashboard queries are bounded, indexed, and measured on realistic data volumes.
- [ ] Add empty, loading, error, and no-permission states for each widget.

## A2. Contacts

- [x] Paginated contacts list, documented at 25 records per page.
- [x] Text search.
- [x] Status filter: lead, active, customer, churned.
- [x] Company filter.
- [x] Sort by activity or name.
- [x] Contact detail page.
- [x] Inline profile editing.
- [x] Contact activity history.
- [x] Related deals.
- [x] Attachments.
- [x] Avatar upload.
- [ ] Add contact owner/assignee.
- [ ] Add tags and saved filters/views.
- [ ] Add custom fields configurable by workspace administrators.
- [ ] Add duplicate detection (email/phone/name + company) and merge flow.
- [ ] Add CSV import with preview, field mapping, validation report, and duplicate strategy.
- [ ] Add CSV export respecting workspace permissions.
- [ ] Add bulk actions (assign, update status, add tag, export, archive).
- [ ] Add contact source and acquisition campaign fields if validated by target customers.
- [ ] Add GDPR/privacy-aware deletion and export workflow appropriate to target jurisdictions.

## A3. Companies

- [x] Company list with search.
- [x] Per-company contact count.
- [x] Per-company deal count.
- [x] Per-company open deal value.
- [x] Company detail page.
- [x] Company profile.
- [x] Related people, deals, and activities.
- [ ] Add pagination and server-side sorting/filtering.
- [ ] Add company owner/assignee.
- [ ] Add tags, custom fields, and saved views.
- [ ] Add company import/export.
- [ ] Add duplicate detection and merge flow.
- [ ] Add a clear archived/deleted state and retention policy.

## A4. Deals and sales pipeline

- [x] Kanban board.
- [x] Drag-and-drop between six documented stages: lead, qualified, proposal, negotiation, won, lost.
- [x] Position ordering within stages.
- [x] List view.
- [x] Deal detail drawer.
- [x] Deal editing.
- [x] Stage history.
- [x] Notes and files on deals.
- [x] New deals appear at the top of a stage.
- [ ] Add deal owner/assignee and team visibility.
- [ ] Add custom pipelines per workspace.
- [ ] Add configurable stages, stage colors, stage probability, and won/lost terminal states.
- [ ] Add required fields and validation rules when moving to selected stages.
- [ ] Add expected close date, weighted pipeline value, and forecast summaries.
- [ ] Add lost-deal reason and competitor/source fields where useful.
- [ ] Add bulk stage/owner updates.
- [ ] Add a safe, concurrency-aware ordering strategy for simultaneous Kanban updates.
- [ ] Add stage conversion and time-in-stage reports.

## A5. Tasks

- [x] Open and completed task lists.
- [x] Due-date ordering.
- [x] Quick complete toggle.
- [x] Optional contact link.
- [x] Optional deal link.
- [ ] Add task assignee and creator attribution.
- [ ] Add priority, description, reminders, and recurring tasks if requested by pilot users.
- [ ] Add task filters by assignee, due date, priority, contact, company, and deal.
- [ ] Add overdue state and notification preferences.
- [ ] Add pagination for large task datasets.
- [ ] Add indexes for workspace/owner, completion state, and due date based on actual query plans.

## A6. Notes and activity timeline

- [x] Typed activity entries: note, call, email, meeting.
- [x] Activities linked to contacts and/or deals; company activity support is also documented in the data model.
- [x] Automatic activity for record creation.
- [x] Automatic activity for deal stage changes.
- [x] Automatic activity for file uploads.
- [x] Activity updates last-activity timestamp for a contact.
- [ ] Add actor/user attribution for team actions.
- [ ] Add visibility rules for private notes vs shared workspace notes if customers need them.
- [ ] Add edit/delete audit semantics and retention rules.
- [ ] Add timeline filters and pagination.
- [ ] Add email/calendar sync only after the target workflow and provider requirements are validated.

## A7. Files and avatars

- [x] File upload up to 10 MB.
- [x] Attach files to a contact, deal, or company.
- [x] Stream file inline or as a download.
- [x] Separate avatar upload up to 4 MB.
- [x] Documented avatar formats: PNG, JPEG, WebP, GIF.
- [x] R2 keys are scoped under the authenticated owner in the current design.
- [ ] Add per-customer storage accounting and quotas.
- [ ] Validate MIME type from file content, not only filename or browser-provided MIME.
- [ ] Add malware scanning or an explicitly documented risk-based alternative before broad commercial use.
- [ ] Add retention, deletion, and backup/restore procedures for objects and metadata.
- [ ] Add upload progress, retry, and clear error states.
- [ ] Add customer data export including file metadata and an approved file-download package.

## A8. Search and navigation

- [x] `Ctrl/⌘ + K` command palette.
- [x] Search contacts, companies, and deals.
- [x] Up to five results per record type in the current documented endpoint.
- [ ] Add pagination or “view all” results.
- [ ] Review whether substring search needs a full-text index for the chosen database.
- [ ] Add keyboard accessibility, focus management, and screen-reader labels.
- [ ] Add permission-aware search so hidden records never appear in results.

## A9. Settings and workspace lifecycle

- [x] Rename workspace.
- [x] Connection status for database, storage, and authentication.
- [x] Restore sample data.
- [x] Delete all workspace data.
- [ ] Separate demo/sample reset from production customer environments; never expose destructive sample reset to a paying customer without a safe confirmation and permission gate.
- [ ] Add workspace profile, logo, timezone, locale, currency, date format, and default preferences.
- [ ] Add user/member management and invitations.
- [ ] Add plan/usage display.
- [ ] Add data export and account closure request.
- [ ] Add explicit backup status and last successful backup display.

## A10. Existing authentication, security, and platform behavior

- [x] Sign in with Freebuff.
- [x] Loopback-only development user fallback documented for local development.
- [x] Fail-closed behavior when production auth is not configured.
- [x] Server-side user scoping using `owner_sub` in the existing CRM.
- [x] Same-origin mutation checks.
- [x] Private/no-store API response caching policy.
- [x] Parameterized SQL and server-side input validation are documented.
- [x] Generic API error responses without SQL or stack traces.
- [x] File downloads first look up an owned database row; client does not submit an R2 key.
- [ ] Add account/session management if supported by the auth provider and business requirements.
- [ ] Add explicit team authorization and role checks before selling to multi-user businesses.
- [ ] Add an audit log for security-sensitive and administrative actions.
- [ ] Add rate limits for login, mutations, search, uploads, and expensive reports.
- [ ] Add security review of CSRF/origin checks, cookies, CORS, CSP, headers, and deployment secrets.
- [ ] Add dependency and vulnerability scanning to the release workflow.
- [ ] Add threat-model documentation and incident-response steps.

## A11. Current technical baseline

- [x] React 19 SPA.
- [x] React Router.
- [x] Tailwind CSS 4.
- [x] TanStack Query 5.
- [x] Hono API on Cloudflare Worker.
- [x] Cloudflare D1 database.
- [x] Cloudflare R2 file storage.
- [x] Freebuff authentication integration.
- [x] TypeScript strict mode.
- [x] Vite + Cloudflare local Worker/Miniflare development setup.
- [x] Freebuff Sites deployment manifest.
- [ ] Introduce versioned database migrations; stop relying on request-time schema creation as the long-term schema evolution mechanism.
- [ ] Split large frontend routes into lazy-loaded chunks where useful.
- [ ] Add production monitoring and error reporting.
- [ ] Add performance budgets and load tests.
- [ ] Document environment-specific deployment and rollback procedures.

---

# Part B — Product direction and target customer

## B1. Initial target niche: small service agencies

**Working hypothesis:** Start with small digital marketing, web development, and other B2B service agencies. Their workflow may fit the existing contacts, companies, deals, tasks, and activity model.

Validate before committing. Interview at least 10–15 owners or managers and ask:

- How do new enquiries arrive?
- Where are leads stored today?
- How are follow-ups assigned and tracked?
- How are proposals sent and tracked?
- What gets missed when a team member is absent or leaves?
- How do owners see pipeline value and expected revenue?
- What tools do they already pay for?
- What would make them switch, and what would prevent switching?
- Who approves software purchases and what budget/process is used?
- Would they pay for configuration, data migration, training, hosting, and ongoing support?

Do not build niche-specific features solely because they sound useful. Record the problem, how often it occurs, current workaround, buyer, and willingness to pay.

## B2. Offer and positioning

Working positioning:

> A managed CRM configured around the way a small agency sells and follows up with clients. Setup, migration, team onboarding, hosting, maintenance, and support are handled as one service.

Do not market it as “another HubSpot” or claim it replaces every CRM. Lead with the workflow you solve and the implementation/support experience.

## B3. Commercial packages

### One-time implementation fee

- [ ] Discovery call and workflow mapping.
- [ ] CRM configuration and branding.
- [ ] Custom pipeline/stage configuration within supported options.
- [ ] Initial workspace and user setup.
- [ ] Data import and migration (with agreed limits and source format).
- [ ] Domain/subdomain configuration where included.
- [ ] Integrations explicitly listed in the proposal.
- [ ] Admin and employee onboarding/training.
- [ ] Handover document and customer admin guide.
- [ ] Initial acceptance checklist signed off by the customer.

### Monthly managed-service retainer

- [ ] Hosting and availability monitoring.
- [ ] Routine security and dependency updates.
- [ ] Backup monitoring and restore-test schedule.
- [ ] Application health and error monitoring.
- [ ] Defined support channel and support hours.
- [ ] Defined response targets by severity; do not promise resolution time you cannot control.
- [ ] A defined number of minor configuration changes or support hours.
- [ ] Monthly usage/health summary if useful to the customer.
- [ ] Renewal, cancellation, data-export, and offboarding process.

### Separately quoted work

- [ ] New integrations not included in the plan.
- [ ] Major custom development.
- [ ] Large data cleanup or migration beyond the agreed allowance.
- [ ] Custom reports or workflows requiring engineering.
- [ ] Additional environments or unusual hosting requirements.
- [ ] On-site training or out-of-hours support.

### Commercial safeguards

- [ ] State exactly what the monthly retainer includes and excludes.
- [ ] Define user, storage, file-size, and usage limits.
- [ ] Define what happens when limits are reached.
- [ ] Define hosting and third-party provider costs, and whether they are included or passed through.
- [ ] Customer owns its business data and can request export in a documented format.
- [ ] Define payment due dates, cancellation notice, suspension grace period, and data-retention/offboarding terms.
- [ ] Do not offer unlimited custom development for a fixed retainer.
- [ ] Use appropriate adult/legal/accounting support for binding contracts, payment accounts, privacy terms, and customer-data obligations.

---

# Part C — Multi-user CRM foundation

**Priority: Critical before selling to teams.** The current CRM is documented as one workspace per signed-in user, with no sharing/team model. This must change before it is positioned as a team CRM.

## C1. Workspace and membership model

- [ ] Add a `workspaces` table/model as the owner of CRM business data.
- [ ] Add `memberships` linking users to workspaces.
- [ ] Support one user belonging to more than one workspace only if the product needs it; otherwise keep the first version simpler.
- [ ] Add workspace owner and active-workspace resolution.
- [ ] Add invitations with single-use, expiring tokens.
- [ ] Add membership removal and user deactivation.
- [ ] Add a workspace switcher only if users can belong to multiple workspaces.
- [ ] Add workspace-level audit events for invitations, role changes, removals, and configuration updates.
- [ ] Ensure users cannot select a workspace merely by sending an arbitrary `workspace_id` in the request.

## C2. Roles and permissions

Initial roles:

- [ ] `owner`: workspace ownership, billing/account controls, all CRM permissions.
- [ ] `admin`: manage users, configuration, pipelines, and CRM data according to the agreed policy.
- [ ] `member`: use CRM records and assigned workflows according to permissions.
- [ ] Optional `viewer`: read-only access if pilot customers require it.

Permission requirements:

- [ ] Define a permission matrix by resource and action: view, create, update, delete, export, assign, manage settings.
- [ ] Enforce permissions on the server, not just by hiding UI controls.
- [ ] Check ownership/assignee visibility where the customer chooses restricted records.
- [ ] Ensure record links are workspace-consistent (a deal cannot link to a contact from another workspace).
- [ ] Ensure search, dashboards, reports, exports, files, and background jobs use the same permission rules.
- [ ] Add tests for every role and cross-workspace access attempts.

## C3. Team collaboration

- [ ] Add created-by and updated-by attribution.
- [ ] Add record owner/assignee for contacts, companies, deals, and tasks.
- [ ] Add team/activity timeline attribution.
- [ ] Add member invitation, resend, revoke, and expiry handling.
- [ ] Add user profile and active/inactive status.
- [ ] Add notification preferences.
- [ ] Add team-level filters and reporting.
- [ ] Add an audit trail for changes to important records.

## C4. Data-model migration from `owner_sub`

- [ ] Back up the existing D1 database and R2 objects before migration.
- [ ] Create a versioned migration for `workspaces` and `memberships`.
- [ ] Create one workspace for every existing `owner_sub`.
- [ ] Create an owner membership for each existing user.
- [ ] Add `workspace_id` to every workspace-owned CRM table.
- [ ] Backfill `workspace_id` from the existing `owner_sub` mapping.
- [ ] Add appropriate composite indexes and relationship constraints where supported.
- [ ] Update every API query/mutation to use the authenticated user's authorized workspace.
- [ ] Update R2 key structure or metadata strategy without breaking existing customer file access.
- [ ] Verify row counts, file counts, relationships, and dashboard totals before switching reads.
- [ ] Keep a rollback plan and old-to-new mapping until migration is verified.
- [ ] Remove obsolete ownership assumptions only after production verification.

---

# Part D — Customer-facing CRM upgrades

## D1. Customization and workspace configuration

- [ ] Workspace name and logo.
- [ ] Brand accent/theme configuration within safe design tokens.
- [ ] Default timezone, locale, date format, and currency.
- [ ] Custom pipelines and pipeline stages.
- [ ] Custom fields for contacts, companies, deals, and tasks.
- [ ] Required-field rules for stage transitions.
- [ ] Workspace-specific record numbering or identifiers if customers need them.
- [ ] Feature flags to enable only supported modules for a customer.
- [ ] A configuration validation screen before changes go live.

## D2. Imports and exports

- [ ] Contact CSV import with field mapping.
- [ ] Company CSV import.
- [ ] Deal import with relationship mapping.
- [ ] Dry-run/preview before committing imports.
- [ ] Row-level error report with downloadable failure CSV.
- [ ] Duplicate detection and merge/review workflow.
- [ ] CSV export for contacts, companies, deals, tasks, and activities according to permissions.
- [ ] Full workspace export in a documented format.
- [ ] File metadata export and controlled file archive export.
- [ ] Import/export audit events.

## D3. Reporting and analytics

- [ ] Pipeline value and weighted pipeline value.
- [ ] Won revenue by month/quarter/year.
- [ ] Deal conversion rate by stage.
- [ ] Deal win/loss ratio.
- [ ] Average deal size.
- [ ] Time to close and time in stage.
- [ ] Lead/contact source report where source tracking exists.
- [ ] Activity and follow-up completion report.
- [ ] Team/assignee performance reports with privacy-aware permissions.
- [ ] Exportable reports.
- [ ] Date-range filtering and timezone correctness.
- [ ] Verify report consistency with source records; avoid separate calculations that disagree with dashboards.

## D4. Workflow automation

Start with a small, safe automation engine only after customer interviews establish repeated workflows.

- [ ] Event triggers: contact created, deal created, stage changed, task overdue, deal won/lost.
- [ ] Conditions: stage, status, owner, date, tags, and selected field values.
- [ ] Actions: create task, assign owner, add activity, send notification, update supported fields.
- [ ] Delay/scheduled actions with a reliable job runner.
- [ ] Automation enable/disable and test mode.
- [ ] Execution history, failure reason, retry policy, and idempotency.
- [ ] Loop protection and per-workspace automation limits.
- [ ] Permission checks for automation-created/updated records.
- [ ] Customer-visible audit trail for automation actions.
- [ ] Do not allow arbitrary code execution or arbitrary outbound URLs in the first version.

## D5. Communication and integrations

Potential integrations; choose based on the first niche and customer interviews:

- [ ] Email provider integration for sending and logging email.
- [ ] Calendar integration for meetings and reminders.
- [ ] Meeting link integration.
- [ ] Form/website lead capture endpoint.
- [ ] Webhooks for approved CRM events.
- [ ] Accounting/invoicing integration only if customers ask for it.
- [ ] Import from common CRM/export formats.
- [ ] API keys with scopes, rotation, expiry, and audit trail.
- [ ] Integration health page and reconnect flow.
- [ ] Per-customer credentials stored in an appropriate secret store; never store secrets in plain-text config or logs.

## D6. Optional AI capabilities

Do not make AI a launch blocker. Consider only validated, role-appropriate use cases:

- [ ] Draft a follow-up email from selected CRM context.
- [ ] Summarize a contact/deal activity timeline.
- [ ] Suggest next actions based on deal state.
- [ ] Search workspace CRM data using permission-filtered retrieval.
- [ ] Generate a dashboard summary from approved aggregate data.
- [ ] Provide workspace-level AI enable/disable controls.
- [ ] Explain what customer data is sent to each configured provider.
- [ ] Require customer admin consent before enabling external AI processing.
- [ ] Do not expose one customer's data to another customer's AI context.
- [ ] Do not allow AI tools to bypass normal authorization checks.
- [ ] Log usage metadata without unnecessarily logging sensitive prompt content.
- [ ] Add provider cost limits, quotas, timeout, retry, and fallback behavior.
- [ ] Clearly label AI-generated content and require user review before sending or applying it.

---

# Part E — Managed multi-instance architecture

## E1. Deployment model

**Recommended first model:** one shared application codebase, deployed separately for each customer, with isolated customer database and file storage where supported and financially practical.

Illustrative structure:

```text
Shared CRM codebase
       |
       +-- Customer A deployment --> Customer A database + file bucket
       |
       +-- Customer B deployment --> Customer B database + file bucket
       |
       +-- Customer C deployment --> Customer C database + file bucket

Central Control Plane
       |
       +-- instance registry and status
       +-- version/release metadata
       +-- usage and plan metadata
       +-- support and deployment operations
```

Implementation decisions to verify before committing:

- [ ] Confirm the hosting provider can provision and manage the required number of separate deployments, databases, buckets, domains, secrets, and backups.
- [ ] Calculate infrastructure cost per customer and expected gross margin.
- [ ] Decide whether each customer gets a separate Worker/site, D1 database, and R2 bucket or a different supported isolation arrangement.
- [ ] Define the supported region/data-location options and disclose them accurately.
- [ ] Document deployment, migration, rollback, backup, restore, and decommission processes.
- [ ] Keep the current CRM stack unless a measured requirement justifies a rewrite. Being a MERN developer is not, by itself, a reason to replace a working Cloudflare architecture.

## E2. Central Control Plane — vendor-only application

The control plane is a separate application. It manages operational metadata for customer instances; it is not a shared CRM database.

### Instance registry

- [ ] Register a customer and its instance.
- [ ] Unique internal customer ID and instance ID.
- [ ] Customer display name and primary contact metadata.
- [ ] Instance URL/domain.
- [ ] Deployment/provider reference.
- [ ] Database/storage resource references (identifiers only; no customer data).
- [ ] Current application version and schema version.
- [ ] Environment: trial, production, staging, suspended, decommissioned.
- [ ] Created date, renewal date, plan, assigned support owner.
- [ ] Instance notes and customer handover record.

### Health monitoring

- [ ] Per-instance health endpoint.
- [ ] Signed heartbeat with instance ID, timestamp, version, and basic status.
- [ ] Heartbeat authentication, replay protection, and key rotation.
- [ ] Last healthy time and current health state.
- [ ] API response time and error rate summaries.
- [ ] Database/storage binding status where safely observable.
- [ ] Alert on failed health checks and missed heartbeats.
- [ ] Maintenance-window state to suppress expected alerts.
- [ ] Do not send customer records, contact names, deal details, file contents, or tokens in heartbeats.

### Version and release management

- [ ] Show current version for each instance.
- [ ] Show available stable release.
- [ ] Record deployment status and release history.
- [ ] Stage releases on a test instance first.
- [ ] Roll out to a small canary group before all customers.
- [ ] Check schema/application compatibility before upgrading.
- [ ] Run versioned migrations as a controlled deployment step.
- [ ] Provide rollback procedure for application code and a recovery procedure for irreversible migrations.
- [ ] Allow customers to have a defined maintenance window if needed.
- [ ] Avoid permanent customer-specific code forks.

### Configuration and feature flags

- [ ] Store non-secret per-instance configuration references.
- [ ] Enable/disable supported modules by plan or customer contract.
- [ ] Set user, storage, upload, and automation limits.
- [ ] Version configuration changes and record who changed them.
- [ ] Validate config before applying it.
- [ ] Keep secrets in deployment/provider secret storage, not the control-plane database.
- [ ] Do not allow arbitrary settings that can weaken authentication or tenant isolation.

### Subscription and usage metadata

- [ ] Customer plan and subscription status.
- [ ] Setup fee and recurring service status recorded for operations/accounting purposes.
- [ ] Renewal date and payment status reference.
- [ ] User count, storage used, file count, and relevant API/automation usage summaries.
- [ ] Plan limits and warning thresholds.
- [ ] Grace-period and suspension workflow.
- [ ] Manual override with reason and audit event.
- [ ] Payment-provider integration only after provider eligibility, legal requirements, and customer demand are confirmed.
- [ ] Never delete customer data automatically just because a payment fails.

### Support operations

- [ ] Customer support record/ticket reference.
- [ ] Instance status and version visible to the support operator.
- [ ] Support severity and response target.
- [ ] Incident timeline and internal notes.
- [ ] Customer communication history.
- [ ] Customer-approved maintenance/support access workflow.
- [ ] Time-limited, reasoned, audited support access if access to customer application data is ever required.
- [ ] Default vendor access to business records should be denied.

### Instance lifecycle

- [ ] Create/provision instance.
- [ ] Configure domain and TLS.
- [ ] Attach database and storage resources.
- [ ] Inject per-instance secrets securely.
- [ ] Deploy approved release.
- [ ] Run initial setup and seed only demo data where appropriate.
- [ ] Complete customer onboarding checklist.
- [ ] Suspend service using a documented grace process.
- [ ] Reactivate service.
- [ ] Export customer data on request/contract end.
- [ ] Decommission only after customer confirmation and retention requirements are satisfied.

## E3. Control-plane security boundaries

- [ ] Separate vendor identity and permissions from customer CRM identities.
- [ ] Require strong authentication and MFA for vendor operators.
- [ ] Use least-privilege provider credentials.
- [ ] Keep deployment secrets out of logs, browser responses, and ordinary database fields.
- [ ] Sign instance-to-control-plane messages.
- [ ] Validate timestamp and nonce to reduce replay risk.
- [ ] Restrict remote actions to an explicit allowlist (deploy approved release, request health check, change approved configuration, etc.).
- [ ] Do not provide a generic remote shell or arbitrary SQL interface in the control plane.
- [ ] Audit every operator action.
- [ ] Separate read-only operations from high-risk actions.
- [ ] Require confirmation/approval for suspend, delete, restore, and production deployment actions.
- [ ] Alert on unexpected control-plane access or changes.

## E4. Shared database alternative — future decision only

A shared multi-tenant database could reduce per-customer infrastructure and deployment overhead, but requires extremely strong tenant scoping and a different operational model.

- [ ] Do not build this before the dedicated-instance model is validated.
- [ ] If considered later, compare cost, operational burden, isolation, customer compliance requirements, backup/restore, noisy-neighbor impact, and migration complexity.
- [ ] Every query, join, aggregation, export, background job, cache key, search result, and file operation must be tenant-scoped.
- [ ] Add automated cross-tenant isolation tests before launch.
- [ ] Decide whether high-value customers can retain dedicated deployments while smaller customers use shared infrastructure.

---

# Part F — Platform reliability, security, and data management

## F1. Database and migrations

- [ ] Replace long-term request-time schema creation with versioned migrations.
- [ ] Track migration version per customer instance.
- [ ] Make migrations repeatable/controlled and safe for deployment automation.
- [ ] Back up before production schema changes.
- [ ] Define forward-fix and rollback strategy; not all migrations are safely reversible.
- [ ] Add foreign keys/relationship constraints where supported and appropriate.
- [ ] Add indexes based on actual query patterns and `EXPLAIN`/query-plan results.
- [ ] Review all list endpoints for hard-coded maximum result counts.
- [ ] Add cursor pagination where large datasets require it.
- [ ] Add query timeouts/bounds and avoid unbounded reports.
- [ ] Test concurrent updates to deals, tasks, imports, and ordering fields.

Known design points to investigate from the current CRM documentation (not confirmed runtime bugs):

- [ ] Deals endpoint is documented with a maximum of 500 records.
- [ ] Tasks endpoint is documented with a maximum of 300 records.
- [ ] Company list pagination is not documented.
- [ ] Global search documents only five results per record type.
- [ ] The tasks table has no index listed in the documentation.
- [ ] No foreign keys are declared in the documented schema.
- [ ] Schema creation is memoized per Worker isolate rather than managed by a migration runner.

## F2. Backups and disaster recovery

- [ ] Automated database backups/snapshots.
- [ ] Object-storage backup or documented recovery strategy for uploaded files.
- [ ] Per-customer backup status in the control plane.
- [ ] Defined recovery point objective (RPO) and recovery time objective (RTO) that match actual infrastructure.
- [ ] Scheduled restore tests in a non-production environment.
- [ ] Verify database records and file objects restore together.
- [ ] Encrypt backups and restrict backup access.
- [ ] Define backup retention and deletion policy.
- [ ] Document incident steps for accidental deletion, corrupted migration, credential compromise, and provider outage.

## F3. Privacy and customer data

- [ ] Publish customer-specific privacy notice and terms reviewed for the actual service.
- [ ] Document what data is collected and where it is hosted.
- [ ] Document subprocessors (hosting, email, analytics, AI, monitoring, payment provider).
- [ ] Define customer data ownership and vendor processing responsibilities.
- [ ] Provide data export and account closure workflow.
- [ ] Define retention periods for production data, backups, logs, and support records.
- [ ] Define deletion timing after cancellation/termination.
- [ ] Minimize sensitive data collection.
- [ ] Restrict access to logs and redact personal/business information where practical.
- [ ] Do not claim legal compliance without checking the laws applicable to the vendor and each customer.

## F4. Monitoring and incident response

- [ ] Structured logs with request ID and instance ID.
- [ ] Error tracking for frontend and backend.
- [ ] Uptime/health monitoring.
- [ ] Latency and error-rate monitoring.
- [ ] Database and storage usage tracking.
- [ ] Alerting for failed backup, migration, deploy, or storage operations.
- [ ] Incident severity levels and escalation process.
- [ ] Customer incident notification template.
- [ ] Post-incident review for serious incidents.
- [ ] Never log access tokens, passwords, API secrets, or raw sensitive file contents.

## F5. File and API safety

- [ ] Enforce upload size limits server-side.
- [ ] Validate allowed file types and content.
- [ ] Generate storage keys server-side.
- [ ] Scope every file lookup and download to the correct customer instance/workspace and permission.
- [ ] Use safe content disposition and `nosniff` headers.
- [ ] Rate-limit expensive endpoints and uploads.
- [ ] Validate every API input with shared schemas.
- [ ] Standardize error codes and client-facing error messages.
- [ ] Prevent mass assignment of protected fields such as owner/workspace IDs, role, and billing status.
- [ ] Use idempotency for retryable actions such as imports, payments, webhooks, and automation execution.

---

# Part G — Frontend and user experience

- [ ] Responsive desktop/tablet/mobile layouts for every customer-facing page.
- [ ] Consistent design system and reusable components.
- [ ] Clear loading, empty, success, validation, and error states.
- [ ] Accessible labels, keyboard navigation, focus management, and contrast.
- [ ] Workspace branding without allowing unsafe arbitrary CSS/HTML.
- [ ] Role-aware navigation and action visibility.
- [ ] Confirm destructive actions and display the scope of what will be deleted.
- [ ] Avoid exposing development/sample-data controls in production customer environments.
- [ ] Add first-run onboarding checklist.
- [ ] Add contextual help and short user guides.
- [ ] Add global command palette results with permission checks and pagination.
- [ ] Add UI tests for core flows and responsive behavior.

---

# Part H — Testing and release gates

The current CRM documentation lists a small auth-focused Bun test suite. Expand automated coverage before onboarding paying customers.

## H1. Backend and API tests

- [ ] Authentication: unauthenticated, expired, invalid, and revoked sessions.
- [ ] Authorization: owner/admin/member/viewer permissions.
- [ ] Cross-customer/workspace access attempts return no data.
- [ ] Record CRUD for contacts, companies, deals, tasks, and activities.
- [ ] Relationship validation for company/contact/deal/task links.
- [ ] File upload, download, replacement, and deletion permissions.
- [ ] Input validation, length boundaries, and invalid enums.
- [ ] Pagination and sort/filter correctness.
- [ ] Import dry-run and commit behavior.
- [ ] Export scope and permissions.
- [ ] Migration from the current schema to workspace-aware schema.
- [ ] Backup/restore verification.
- [ ] Rate limiting and error handling.
- [ ] Automation idempotency and retry behavior, once automations are added.

## H2. Frontend tests

- [ ] Sign-in and sign-out.
- [ ] Workspace setup and settings.
- [ ] Invite and accept membership.
- [ ] Role-based access and navigation.
- [ ] Contact/company/deal/task flows.
- [ ] Kanban drag/drop and concurrent state handling.
- [ ] Upload and download.
- [ ] Search and command palette.
- [ ] Import/export flows.
- [ ] Responsive layouts and keyboard accessibility.
- [ ] Loading, empty, and error states.

## H3. End-to-end and operational checks

- [ ] Clean install and first customer setup.
- [ ] Deploy new version to staging instance.
- [ ] Run migrations.
- [ ] Smoke-test core CRM actions.
- [ ] Roll back application release.
- [ ] Restore a customer backup to a test environment.
- [ ] Simulate a customer instance going offline and verify alerting.
- [ ] Verify the control plane cannot read customer CRM records.
- [ ] Verify support access requires approval and is audited.
- [ ] Run a load test using realistic record counts and file volumes.

## H4. Release gate

Do not deploy a release to every customer unless:

- [ ] Typecheck and production build pass.
- [ ] Unit, integration, and relevant end-to-end tests pass.
- [ ] Migration tested against a copy of production-like data.
- [ ] Backup completed and restore path known.
- [ ] Security/tenant-isolation tests pass.
- [ ] Release notes and rollback plan are ready.
- [ ] Staging/canary instance passes smoke tests.

---

# Part I — Customer onboarding, support, and sales operations

## I1. Lead and sales pipeline for your own service business

- [ ] Maintain a list of target businesses and decision-makers.
- [ ] Track outreach date, channel, response, discovery call, demo, pilot, proposal, and result.
- [ ] Record customer pain points in their own words.
- [ ] Track objections and reasons for not buying.
- [ ] Track setup fee, monthly fee, hosting costs, support hours, and renewal status.
- [ ] Keep product feature requests separate from one customer's custom requests.

## I2. Customer onboarding checklist

- [ ] Confirm customer fit and use case.
- [ ] Confirm scope, deliverables, exclusions, setup fee, retainer, and support expectations.
- [ ] Confirm data ownership, privacy terms, retention, and cancellation/offboarding terms.
- [ ] Collect customer branding and configuration requirements.
- [ ] Provision isolated instance and resources.
- [ ] Configure domain/TLS and authentication.
- [ ] Import sample/test data first; validate mapping before production import.
- [ ] Import approved customer data.
- [ ] Create administrator account and invite team.
- [ ] Configure pipeline, roles, fields, and notifications.
- [ ] Train customer administrator and key users.
- [ ] Complete acceptance checklist.
- [ ] Provide documentation and support contact.
- [ ] Record instance ID, version, renewal date, plan, and support details in the control plane.

## I3. Customer support and service boundaries

- [ ] Define support channels and operating hours.
- [ ] Define severity levels (critical outage, major feature impaired, normal issue, request).
- [ ] Define response targets realistically.
- [ ] Define included support allowance each month.
- [ ] Define rate/quote process for work outside scope.
- [ ] Maintain incident and support history.
- [ ] Notify customers of planned maintenance and material incidents.
- [ ] Provide a documented data export and offboarding path.

## I4. Sales materials

- [ ] One-page website describing the target customer and outcomes.
- [ ] Product demo environment with realistic fictional data.
- [ ] Short demo script focused on a specific business workflow.
- [ ] Implementation checklist and proposal template.
- [ ] Clear package comparison and retainer scope.
- [ ] Case study from a real pilot only, with customer permission and accurate metrics.
- [ ] Customer testimonial only with explicit permission.
- [ ] Avoid unsupported claims about security, compliance, uptime, ROI, or AI accuracy.

---

# Part J — Suggested implementation phases

Do not build the central control plane first. Prove that one customer will pay for the service, then standardize the process and automate it.

## Phase 0 — Validate the business (before major development)

- [ ] Pick one initial customer niche to test (starting hypothesis: small digital/web/marketing agencies).
- [ ] Interview 10–15 owners/managers.
- [ ] Identify the three most repeated workflow problems.
- [ ] Review the tools customers already use and why those tools are insufficient for them.
- [ ] Create a short demo script and collect feedback.
- [ ] Ask for a paid pilot, not only opinions.
- [ ] Decide whether the evidence supports continuing with this niche.

**Exit criteria:** At least one business agrees to a paid pilot or gives a concrete, documented reason why the offer is not yet compelling. If nobody is willing to pay after meaningful discovery and demonstrations, revisit the niche or offer before adding features.

## Phase 1 — Make one CRM instance sellable

- [ ] Fix verified defects from source-code review.
- [ ] Add versioned migrations.
- [ ] Add complete backup and restore procedures.
- [ ] Add export and safe customer deletion/offboarding.
- [ ] Add team membership, roles, and server-side permissions.
- [ ] Add record assignees and activity attribution.
- [ ] Review hard-coded list limits and implement pagination.
- [ ] Add storage usage and upload controls.
- [ ] Add audit logs for important changes.
- [ ] Expand automated tests.
- [ ] Add monitoring, logging, and deployment rollback documentation.

**Exit criteria:** One real customer can use the CRM with multiple employees; their data is isolated; data can be exported and restored; core flows and role boundaries are tested.

## Phase 2 — Deliver the managed-service offer

- [ ] Create a repeatable customer setup checklist.
- [ ] Create configuration-based branding and pipeline setup.
- [ ] Define setup fee and recurring retainer inclusions/exclusions.
- [ ] Define hosting, storage, user, and support limits.
- [ ] Onboard the first two or three pilot customers.
- [ ] Measure actual support and maintenance time per customer.
- [ ] Track infrastructure cost and gross margin per customer.
- [ ] Collect feedback and renewals.
- [ ] Convert repeated custom requests into general features only when multiple customers need them.

**Exit criteria:** The onboarding process is repeatable, customers use the system, at least one customer renews, and support/hosting economics are understood.

## Phase 3 — Standardize multiple customer instances

- [ ] Create a documented deployment template.
- [ ] Use one shared codebase and versioned releases.
- [ ] Automate creation of database/storage resources where provider tooling allows.
- [ ] Automate domain and secret configuration where safe.
- [ ] Add instance IDs and version reporting.
- [ ] Add customer-specific configuration files/records.
- [ ] Add health endpoint and signed heartbeat protocol.
- [ ] Test upgrades and rollback on a staging instance.
- [ ] Maintain per-customer backup and restore procedure.

**Exit criteria:** A second and third customer can be provisioned without copying and manually modifying a separate code fork.

## Phase 4 — Build the central Control Plane

- [ ] Build vendor-only authentication and MFA.
- [ ] Build instance registry.
- [ ] Build health and heartbeat dashboard.
- [ ] Build version and deployment history.
- [ ] Build feature/configuration management.
- [ ] Build usage and subscription metadata.
- [ ] Build support and incident tracking.
- [ ] Add audited lifecycle actions (provision, suspend, reactivate, decommission).
- [ ] Add controlled release rollout and canary deployment.
- [ ] Verify that customer record data is not copied into the control plane.

**Exit criteria:** You can manage operational status and releases across customer instances without logging into each customer database or maintaining separate code forks.

## Phase 5 — Productize and scale carefully

- [ ] Add only integrations requested by several customers.
- [ ] Add automation builder when repeated workflows justify it.
- [ ] Add reporting improvements based on customer decisions.
- [ ] Consider self-service signup only after onboarding is standardized.
- [ ] Consider shared multi-tenancy only after comparing cost and operational complexity with dedicated instances.
- [ ] Review support capacity and infrastructure cost before increasing customer count.
- [ ] Formalize release cadence, incident response, privacy/security reviews, and customer renewal process.

**Exit criteria:** New customers can be onboarded predictably, support burden is manageable, customers renew, and the service has positive unit economics.

---

# Part K — First engineering sprint

Start with this list. It is intentionally smaller than the full roadmap.

## Sprint 1: audit and foundation

- [ ] Obtain the actual source repository/ZIP and review all Worker routes, `db.ts`, auth middleware, file routes, and frontend API hooks.
- [ ] Create a bug ledger with severity, reproduction steps, affected route/component, fix, and regression test.
- [ ] Run current typecheck, build, and tests; save baseline results.
- [ ] Inspect SQL query plans for contacts, companies, deals, tasks, search, and dashboard queries.
- [ ] Identify every hard-coded result limit.
- [ ] Design the workspace/membership schema and migration plan.
- [ ] Define the initial role/permission matrix.
- [ ] Decide the first pilot customer niche after discovery interviews.

## Sprint 2: team-ready CRM

- [ ] Add workspace and membership migration.
- [ ] Backfill existing users into workspaces.
- [ ] Add server-side active-workspace resolution.
- [ ] Add owner/admin/member permissions.
- [ ] Add invitation and member-management flows.
- [ ] Add record assignees and activity attribution.
- [ ] Add cross-workspace isolation tests.

## Sprint 3: production readiness

- [ ] Add versioned migrations and deployment migration command.
- [ ] Add backup/restore and export workflows.
- [ ] Add pagination/index improvements.
- [ ] Add storage usage accounting and limits.
- [ ] Add audit log and structured operational logs.
- [ ] Add error monitoring and health checks.
- [ ] Write customer setup, support, and offboarding runbooks.

## Sprint 4: paid pilot delivery

- [ ] Prepare customer-specific demo configuration.
- [ ] Prepare implementation proposal and retainer scope.
- [ ] Onboard the first paid pilot.
- [ ] Measure time spent on setup, support, and maintenance.
- [ ] Collect usage and feedback after the customer has used the CRM.
- [ ] Prioritize changes based on repeated customer problems.

---

# Part L — Decisions to record before implementation

Fill these in as the product becomes clearer. Do not silently make permanent architecture choices without recording why.

| Decision | Current working choice | Final decision / notes |
|---|---|---|
| Initial niche | Small digital/web/marketing agencies | _To validate_ |
| Commercial model | One-time setup + monthly managed-service retainer | _To validate with paid pilots_ |
| Initial hosting model | Separate customer deployment and data resources where feasible | _Confirm provider capability and cost_ |
| Codebase model | One shared codebase; no per-customer forks | _Recommended_ |
| CRM database | Keep current D1 architecture initially unless evidence justifies a change | _Review capacity and customer requirements_ |
| Authentication | Keep current auth integration initially if it meets customer and operational needs | _Review multi-user support_ |
| Control plane | Separate vendor-only application | _Build after repeatable customer deployments_ |
| Customer data in control plane | Operational metadata only | _Required boundary_ |
| Initial roles | Owner, Admin, Member; optional Viewer | _Define permission matrix_ |
| Currency/timezone | Explicit workspace settings | _Implement and test_ |
| AI | Optional, off by default, permission-scoped | _Not a launch blocker_ |
| Billing provider | Not selected | _Check availability, eligibility, fees, and legal requirements_ |
| Support SLA | Defined per package; do not overpromise | _Set after measuring capacity_ |

---

# Definition of “ready for first paying customer”

A customer should not be onboarded as a paying production user until all of the following are true:

- [ ] The customer workflow and scope are understood.
- [ ] Multiple employees can use the workspace with server-enforced roles.
- [ ] Customer data is isolated from other customer instances/workspaces.
- [ ] Every list/report/search/export is appropriately permission-scoped.
- [ ] Database migrations are versioned and tested.
- [ ] Backups exist and a restore has been tested.
- [ ] Customer can export their records and request offboarding.
- [ ] Uploads and downloads are access-controlled.
- [ ] Production secrets are managed safely.
- [ ] Monitoring and alerting are active.
- [ ] Support scope and response expectations are written down.
- [ ] Setup fee, monthly retainer, exclusions, limits, and cancellation terms are clear.
- [ ] The customer has tested and accepted the configured workflow.

**Do not treat a successful demo or a clean build as proof of production readiness.** A production customer needs reliable operations, secure data handling, support boundaries, and a tested recovery path.

---

## Source and scope notes

This roadmap uses the documented current CRM features and architecture as the baseline. The CRM documentation describes a single-tenant-per-user product with React, Hono, Cloudflare Worker, D1, R2, and Freebuff authentication. It documents current hard limits and a small auth test suite that should be reviewed in source code.

The separate People Workspace documentation describes an Express/Mongoose/React application with one company per installation, company-scoped records, role-based access, a vendor-only Superadmin console, and substantial test/QA documentation. It also explicitly states that there is no cross-company console or billing across installations. Its tenant-plugin and role-separation patterns may inform the CRM design, but People Workspace-specific HR features are not automatically requirements for the CRM.

**No code-level bug is declared fixed or confirmed by this roadmap.** The current source repository must be inspected and tests must be run before treating suspected issues as verified bugs.
