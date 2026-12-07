# Contributing

Read [`agent.md`](agent.md) first. It is the rulebook: read before you write, no
placeholders, migrations are append-only, every tenant query filters
`workspace_id` from the session, free tier only.

## Run it locally

```bash
npm install
cp .env.example .env          # public Firebase web config
cp .env.example .dev.vars     # Worker variables, same file, different values
npm run migrate               # creates the local D1 schema
npm run dev                   # http://localhost:5173
```

`/demo` needs no Firebase project: it is a public, read-only workspace.

## Add a migration

1. Add `migrations/00NN_what_it_does.sql` with the next number. Never edit an
   applied file.
2. Bump `SCHEMA_VERSION` in `src/worker/db.ts` to that number.
3. `npm run migrate`, then `npm run check:schema`.
4. Add a test that proves the new table is tenant-scoped: one workspace creates
   a row, another gets `404` for GET, PATCH and DELETE (`tests/isolation.test.mjs`
   is the pattern). `tests/schema-version.test.mjs` fails if the version drifts.
5. Remote order: back up, `npm run migrate:remote`, `npm run check:schema -- --remote`,
   deploy.

## Add a route

1. Types and the request parser in `src/shared/schemas.ts` (no Zod here; the
   parsers are hand-written and shared with the forms).
2. Handler in `src/worker/routes/<name>.ts`, mounted in `src/worker/index.ts`.
   Workspace comes from `c.get('workspace').id`. Never from input.
3. Role check with `forbidUnless(c, action)`; a record-level check with
   `forbidRecord` for update/delete.
4. Test it in `tests/`, including: happy path, validation failure, the role that
   may not call it, and a foreign workspace's id answering `404`.
5. `npm run check:tenant` fails if a statement touching a tenant table has no
   `workspace_id` predicate.

## Test suite

```bash
npm run typecheck
npm test
```

`npm test` runs the tenant-SQL lint, the control-plane lint, applies migrations,
starts a Worker on port 5299 and runs `node --test` serially. Most suites run the
Worker in-process (`tests/support/worker.mjs`); the 14-step product scenario is
`tests/e2e-scenario.test.mjs`.

Fix the code, not the test. A failing test is the contract talking.

## Commits

One line, imperative, no emoji, no trailing period. Explain why in the body when
the change is not obvious. Example:

```
Reject an import past the free-plan record cap
```

Keep one logical change per commit, and make sure typecheck, tests and build
pass before you push. CI runs the same commands on every push.
