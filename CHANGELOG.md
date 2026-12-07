# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[semantic versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-07

First public release. This is a working multi-workspace CRM that runs as one
Cloudflare Worker: React app, Hono API, D1 for rows and R2 for files, with
Firebase Authentication for identity. Every tenant-owned table carries
`workspace_id` and every query takes it from the signed-in user's membership, so
two workspaces on the same deployment cannot read each other's rows. The public
demo at `/demo` is a separate read-only workspace with sample data.

### Added

- Contacts, companies, deals, tasks and an activity feed, with pagination
  (25 rows per page by default) and a per-stage Kanban board that moves cards by
  neighbour and version instead of absolute positions.
- Custom fields per record type (text, number, date, select, multiselect), and
  multiple pipelines with editable stages and probabilities.
- CSV import with a mapping preview and a 2,000-row cap, plus CSV export per
  entity and a full workspace backup as JSON.
- Web-to-lead forms with a public page, honeypot, per-IP rate limit and a
  "created" activity on the contact they produce.
- Duplicate detection by email, phone, domain and name, with a merge that moves
  deals, tasks, notes and files to the surviving record.
- Email templates with merge tags, sequences executed by a 15-minute cron, and
  auto-stop when a contact replies or the deal closes.
- @mentions in notes that create notifications, and a 30-day trash with restore.
- Public share links for deals and companies, hashed at rest, expiring, and
  redacted: no emails, phone numbers or internal notes in the payload.
- Roles (owner, admin, member, viewer) enforced by one matrix in the Worker, plus
  invitations that are single-use, email-bound and stored as hashes.
- Saved segments (named list filters), a keyboard command palette, a shortcuts
  sheet and a five-step onboarding tour.
- Free-plan meters for records, members, files, AI drafts, emails, imports and
  R2 operations, returning `402` or `429` with the metric, limit and reset time.
- An aggregate-only platform console at `/platform` for the operator: totals,
  per-workspace counts, usage, an audit log, workspace suspension and a kill
  switch. It cannot read customer record contents; a lint enforces that.
- 271 tests across 42 files, including a 14-step end-to-end scenario, tenant
  isolation per table, permissions, limits, uploads and migrations.

### Known limitations

- Authentication is Firebase-only: Google sign-in and email/password. There is
  no SAML, no SCIM and no enforced MFA.
- One workspace per person. `memberships` is many-to-many, but resolution takes
  the newest active membership; there is no workspace switcher.
- Multi-tenancy is complete in the query layer and the API, but the product is
  still single-workspace per user. The UI has no concept of switching.
- The demo workspace is one shared tenant, re-seeded by a nightly cron. Anyone
  with the link sees the same sample data.
- AI drafting needs a Workers AI binding and is absent otherwise (the button
  hides itself). It is capped at 50 drafts per workspace per day, not by token
  count.
- Search is `LIKE`-based. That is fine under the 10,000-record cap and slow
  beyond it; there is no full-text index yet.
- Webhook retries and cadence steps run on cron, so a delivery can be up to 15
  minutes late. There is no queue.
- Backups are operator-run: a nightly D1 export in CI plus a JSON export from
  Settings. Restore is a documented manual procedure, not a button.

[0.1.0]: https://github.com/MuhammadAsharKhan/trellis/releases/tag/v0.1.0
