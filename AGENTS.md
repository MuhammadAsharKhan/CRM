# AGENTS.md

The project rules for this repository live in [`agent.md`](./agent.md). Read that file before making any change; it is the single source of truth for agent instructions.

Quick summary of what it requires:

- Read the relevant files before writing (`src/worker/**`, `src/app/**`, `src/shared/**`, `migrations/**`, `tests/**`, `wrangler.jsonc`, `docs/update.md`, `docs/multiuser-design.md`, `docs/bug-ledger.md`).
- No invented APIs, no placeholders, no fabricated test results.
- Run `npm run typecheck && npm test` after every prompt; fix the code, never the test.
- Migrations are append-only; bump `SCHEMA_VERSION` in `src/worker/db.ts` to the highest migration number.
- Every tenant-owned query filters `workspace_id` from the authenticated session, never from a header, query string, or request body.
- Free tier only.
- Work until done — no plans or partial implementations.
