# Security policy

## Reporting a vulnerability

Email **MuhammadAsharKhan@users.noreply.github.com** with a description, the
steps to reproduce, and what you expected instead. If you prefer, open a private
advisory through GitHub's Security tab.

Do not open a public issue for a vulnerability and do not test against other
people's workspaces. If you need a workspace to test in, create your own.

I will acknowledge a report within 7 days and tell you whether I can reproduce
it. Please give me 90 days before publishing details, so a fix can be deployed.
If the fix ships sooner, I will say so and you are free to publish after that.

## Scope

In scope:

- The Worker in `src/worker` and its routes, including authentication and the
  permission matrix.
- The D1 schema in `migrations` and the tenancy rule that every query filters
  `workspace_id` from the session.
- R2 key handling in `src/worker/routes/files.ts` and `src/worker/file-type.ts`.
- The Firebase ID token verification path in `src/worker/firebase.ts`.
- Public surfaces: share links (`/s/:token`), lead forms (`/f/:slug`,
  `/api/public/forms/:slug`), invitations, and the read-only demo.
- The platform control plane (`/api/platform`) and its aggregate-only rule.

Out of scope:

- Vulnerabilities in third-party dependencies. Report those upstream; the repo
  runs `npm run audit` against OSV in CI, and a HIGH or CRITICAL advisory fails
  the build.
- The public demo workspace. It is shared, read-only sample data with no real
  customer records, and anyone with the link sees the same content.
- Firebase's own service. Report those to Google.
- Denial of service through volume. The free plan caps and the platform kill
  switch are documented; a traffic flood is not a security report.
- Anything that requires the reporter to already hold a valid session for the
  workspace under attack.

## What this project does not promise

There is no bug bounty. There is no 24-hour response team; this is a
single-maintainer project. The deployed instance may be reset or taken offline
while a report is handled.

## Supported versions

Only the latest commit on `main` is supported. There are no backported fixes for
older commits.
