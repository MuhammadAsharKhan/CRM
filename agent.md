# Agent Rules

GLOBAL RULES — apply to every task in this project:

1. **READ BEFORE WRITE.** Before changing anything, read the relevant files:
   `src/worker/**`, `src/app/**`, `src/shared/**`, `migrations/**`, `tests/**`,
   `wrangler.jsonc`, `docs/update.md`, `docs/multiuser-design.md`, `docs/bug-ledger.md`.
   Do not guess file names or APIs. If a file does not exist, say so and stop.

2. **NO HALLUCINATION.** Do not invent Cloudflare APIs, Firebase APIs, D1 syntax,
   or library functions. If unsure, check the installed package's TypeScript
   types or the official docs. Never fabricate a passing test result.

3. **NO PLACEHOLDERS.** No TODO, FIXME, "implement later", mock data left in
   production paths, or commented-out code. Every route must work end-to-end.

4. **TESTS ARE THE CONTRACT.** After every prompt, run:
   ```
   npm run typecheck && npm test
   ```
   plus any new tests you added. If a test fails, fix the code — never delete
   or skip the test to make it pass.

5. **MIGRATIONS ARE APPEND-ONLY.** Never edit an applied migration. Add the next
   number. Bump `SCHEMA_VERSION` in `src/worker/db.ts` to the highest migration
   number after every migration you add.

6. **TENANT ISOLATION IS NON-NEGOTIABLE.** Every tenant-owned query filters
   `workspace_id` taken from the authenticated session — never from a header,
   query string, or client body. Add a test for every new table.

7. **FREE TIER ONLY.** No paid add-ons, no paid APIs, no paid email providers
   beyond free-tier SMTP. Every feature must fit inside the limits below:
   - Workers: 100k requests/day, 10 ms CPU/request
   - D1: 5M row reads/day, 100k row writes/day, 5 GB total, 500 MB per DB
   - R2: 10 GB storage, 1M Class A/month, 10M Class B/month, free egress
   - Workers AI: 10,000 Neurons/day, resets 00:00 UTC
   - Firebase Auth (Spark): 50,000 MAU, 3,000 daily active users

8. **WORK UNTIL DONE.** Do not stop at "here is a plan" or "here is a partial
   implementation". Keep going until every acceptance criterion is met and
   the verification commands pass. If you hit a blocker, diagnose it and fix
   it — do not hand back an incomplete task.
