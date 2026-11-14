# Hard-coded limits

State after Step 4 (pagination and bounds). Every list endpoint is now windowed and reports `total`/`hasMore`; nothing is silently truncated.

## Page size

| Rule | Value | Where |
| --- | --- | --- |
| Maximum `pageSize` on any list | **100** (`MAX_PAGE_SIZE`) | `src/shared/pagination.ts` |
| Default `pageSize` | 25 | `readPaging()` default |
| `pageSize=0` or negative | coerced to 1 | `readPaging()` |
| `page` negative/non-numeric | coerced to 0 | `readPaging()` |

## Per endpoint

| Endpoint | Default | Max | Shape |
| --- | --- | --- | --- |
| `GET /api/contacts` | 25 | 100 | `{ items, total, page, pageSize, hasMore }` |
| `GET /api/companies` | 25 | 100 | same + `sort=name\|recent` |
| `GET /api/tasks` | 25 | 100 | same + `status=open\|done\|all`, `q`, `contactId`, `dealId` |
| `GET /api/deals?view=list` | 50 | 100 | same |
| `GET /api/deals?perStage=` | 60 per stage | 200 per stage | `{ items, hasMore: {stage: bool}, perStage }` |
| `GET /api/deals?stage=&limit=&cursor=` | 50 | 200 | `{ items, nextCursor }` (single column slice) |
| `GET /api/activities?contactId\|dealId\|companyId` | 50 | 100 | `{ items, total, page, pageSize, hasMore }` |
| `GET /api/search` (grouped) | 5 per type | 5 | `{ contacts, companies, deals }` |
| `GET /api/search?type=contacts\|companies\|deals` | 25 | 100 | `{ items, total, page, pageSize, hasMore }` |

Detail endpoints still return a first page of their timeline (contact 50, deal 50, company 30) and now also return `activityTotal`, so the client knows whether more exist and can page via `/api/activities`.

## Fixed UI aggregates (bounded, not lists)

| Item | Limit | Where |
| --- | --- | --- |
| Overview recent activity | 8 | `routes/workspace.ts` |
| Overview upcoming tasks | 6 | `routes/workspace.ts` |

## Uploads

| Limit | Value | Where |
| --- | --- | --- |
| File size | 10 MB | `routes/files.ts` |
| Avatar size | 4 MB | `routes/files.ts` |
| Avatar formats | png/jpeg/webp/gif (client MIME) | `routes/files.ts` (B-02) |

## Input caps (silent truncation, unchanged)

Contact first/last 80, email 160, phone 40, title 80; company name 100, domain 120, industry 60, size 30, location 80; deal title 120; task title 160; activity body 2000; file name 200; workspace name 60. Truncation is still silent rather than a 400 (see Step 6 for shared validation).

## Kanban ordering

| Item | Value | Where |
| --- | --- | --- |
| Board slice per stage | 60 default, 200 max | `GET /api/deals?perStage=` |
| Cursor page size | 50 default, 200 max | `GET /api/deals?stage=` |
| Cursor encoding | `<position>\|<id>` | `parseCursor()` |
| Position values | client-supplied float, unchanged | `PATCH /api/deals/:id` (B-06) |

## Not limited at all

- Request rate (any endpoint).
- Total storage or record count per workspace.
- Concurrent connections/sessions (there are none).
- Import/upload concurrency or retries.
