# Architecture decisions

Format: decision, options considered, reason, date.

## The five that explain the shape

### Cloudflare Workers + D1 + R2

**Context.** A small CRM needs an API, a database, file storage and a scheduled
job. The usual answer is a Node server, a managed Postgres and an object store:
three bills, three dashboards, and a deploy that can half-succeed.

**Decision.** Everything runs in one Worker, with D1 for rows and R2 for bytes.
Cron triggers replace a job runner. There is no container and no separate
frontend host: the Worker serves the built assets too.

**Consequence.** One deploy unit, one set of logs, and the free tier covers a
small team (100k requests/day, 5 GB D1, 10 GB R2). The cost is a 10 ms CPU
budget per request and no long-lived connections, which is why AI drafting and
CSV import are bounded and webhook retries ride the cron rather than a queue.

### Firebase Auth for identity, the Worker for authorization

**Context.** Building password reset, email verification and Google sign-in
correctly is weeks of work and a permanent liability. But a hosted provider's
"roles" are not the product's permission model.

**Decision.** Firebase mints and verifies the ID token. The Worker verifies that
token's issuer and audience, then resolves the workspace and role from its own
`memberships` table and enforces them in `src/worker/permissions.ts`.

**Consequence.** No password ever reaches this codebase, and every role check
lives in one auditable matrix. The trade-off is a hard dependency on one Firebase
project, and no SAML/SCIM until someone writes an adapter.

### Row-level tenancy instead of database-per-tenant

**Context.** Isolation by separate database is the strongest boundary and the
worst fit for the free tier: D1 has one database per project in practice, and
local development would need N databases.

**Decision.** One database, `workspace_id` on every tenant row, resolved from
membership and filtered in every statement. A lint enforces the filter and an
isolation suite proves it per table.

**Consequence.** Cheap, fast, and easy to run locally. The risk moves into code
review: one forgotten predicate is a cross-tenant read, which is why the lint
runs before the tests rather than after them.

### Shared parsers instead of Zod

**Context.** Validation has to agree between the Worker and the forms. A schema
library would do that, at the cost of a runtime dependency in the Worker bundle
and a rewrite of every existing check.

**Decision.** Hand-written parsers in `src/shared/schemas.ts`, imported by both
sides, returning `{ ok, value, fields }` or a stable error code.

**Consequence.** No dependency, no bundle growth, and field-level messages that
read like product copy. The cost is discipline: every new payload needs a parser,
and there is no automatic type inference from it.

### Append-only migrations

**Context.** The Worker and the database deploy separately. A migration that
drops a column while the previous Worker version is still serving takes the app
down.

**Decision.** Numbered SQL files, applied in order and recorded in
`schema_migrations`; never edited once applied. The Worker refuses to serve when
the applied version is behind `SCHEMA_VERSION`, and a test fails when the two
disagree.

**Consequence.** Schema history is reviewable, deploys fail loudly instead of
half-working, and rollbacks are "deploy the old code, forward-fix the data".
There is no down-migration, by design; `docs/runbook.md` documents the three
recovery paths.

Earlier decisions, still in force, are recorded in [decisions-history.md](decisions-history.md).
