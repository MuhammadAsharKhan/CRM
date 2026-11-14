-- Volume fixture for query-plan measurement. Local only; never run against production.
-- Target: 10k companies, 50k contacts, 20k deals, 50k tasks, 200k activities,
-- all owned by the single workspace owner 'local-user'.

INSERT INTO companies (id, owner_sub, name, domain, industry, size, location, hue, created_at, updated_at)
WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 10000)
SELECT 'co-' || i, 'local-user', 'Company ' || i,
       'company' || i || '.example',
       CASE i % 8 WHEN 0 THEN 'Software' WHEN 1 THEN 'Logistics' WHEN 2 THEN 'Healthcare'
                  WHEN 3 THEN 'Design' WHEN 4 THEN 'Data' WHEN 5 THEN 'Energy'
                  WHEN 6 THEN 'Finance' ELSE 'Media' END,
       CASE i % 4 WHEN 0 THEN '10 to 50' WHEN 1 THEN '50 to 200' WHEN 2 THEN '200 to 500' ELSE '1000+' END,
       'City ' || (i % 60), i % 360,
       1700000000000 - i * 60000, 1700000000000 - i * 30000
FROM seq;

INSERT INTO contacts (id, owner_sub, company_id, first_name, last_name, email, phone, title, status, avatar_key, hue, last_activity_at, created_at, updated_at)
WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 50000)
SELECT 'ct-' || i, 'local-user', 'co-' || ((i % 10000) + 1),
       'First' || i, 'Last' || i, 'person' || i || '@example.com', '+1 555 ' || (1000000 + i),
       'Title ' || (i % 40),
       CASE i % 4 WHEN 0 THEN 'lead' WHEN 1 THEN 'active' WHEN 2 THEN 'customer' ELSE 'churned' END,
       NULL, i % 360,
       1700000000000 - i * 5000, 1700000000000 - i * 90000, 1700000000000 - i * 5000
FROM seq;

INSERT INTO deals (id, owner_sub, title, company_id, contact_id, value, stage, position, close_date, created_at, updated_at)
WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 20000)
SELECT 'dl-' || i, 'local-user', 'Deal ' || i,
       'co-' || ((i % 10000) + 1), 'ct-' || ((i % 50000) + 1),
       (i * 137) % 100000,
       CASE i % 6 WHEN 0 THEN 'lead' WHEN 1 THEN 'qualified' WHEN 2 THEN 'proposal'
                  WHEN 3 THEN 'negotiation' WHEN 4 THEN 'won' ELSE 'lost' END,
       i % 200, date(1700000000 + (i % 365) * 86400, 'unixepoch'),
       1700000000000 - i * 40000, 1700000000000 - i * 20000
FROM seq;

INSERT INTO tasks (id, owner_sub, title, due_at, done_at, contact_id, deal_id, created_at)
WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 50000)
SELECT 'tk-' || i, 'local-user', 'Task ' || i,
       1700000000000 + (i % 120) * 86400000,
       CASE WHEN i % 3 = 0 THEN 1700000000000 - i * 1000 ELSE NULL END,
       'ct-' || ((i % 50000) + 1),
       CASE WHEN i % 2 = 0 THEN 'dl-' || ((i % 20000) + 1) ELSE NULL END,
       1700000000000 - i * 30000
FROM seq;

INSERT INTO activities (id, owner_sub, kind, body, contact_id, deal_id, company_id, created_at)
WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM seq WHERE i < 200000)
SELECT 'ac-' || i, 'local-user',
       CASE i % 4 WHEN 0 THEN 'note' WHEN 1 THEN 'call' WHEN 2 THEN 'email' ELSE 'meeting' END,
       'Activity body ' || i || ' — a realistic length note that the timeline would render in full.',
       'ct-' || ((i % 50000) + 1),
       CASE WHEN i % 3 = 0 THEN 'dl-' || ((i % 20000) + 1) ELSE NULL END,
       CASE WHEN i % 5 = 0 THEN 'co-' || ((i % 10000) + 1) ELSE NULL END,
       1700000000000 - i * 1000
FROM seq;

ANALYZE;
