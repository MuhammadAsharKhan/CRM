-- EXPLAIN QUERY PLAN for the queries the Worker actually runs.
-- Parameter values are inlined so the plan is identical to a bound statement.

-- Q1 contacts list, default sort (activity)
EXPLAIN QUERY PLAN
SELECT c.*, co.name AS company_name FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub
WHERE c.owner_sub = 'local-user' ORDER BY c.last_activity_at DESC LIMIT 25 OFFSET 0;

-- Q2 contacts list, sort by name
EXPLAIN QUERY PLAN
SELECT c.*, co.name AS company_name FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub
WHERE c.owner_sub = 'local-user' ORDER BY c.last_name ASC, c.first_name ASC LIMIT 25 OFFSET 25;

-- Q3 contacts list, filters (status + company)
EXPLAIN QUERY PLAN
SELECT c.*, co.name AS company_name FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub
WHERE c.owner_sub = 'local-user' AND c.status = 'lead' AND c.company_id = 'co-42'
ORDER BY c.last_activity_at DESC LIMIT 25 OFFSET 0;

-- Q4 contacts list, text search
EXPLAIN QUERY PLAN
SELECT c.*, co.name AS company_name FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub
WHERE c.owner_sub = 'local-user' AND (c.first_name || ' ' || c.last_name LIKE '%Last42%' OR c.email LIKE '%Last42%' OR co.name LIKE '%Last42%')
ORDER BY c.last_activity_at DESC LIMIT 25 OFFSET 0;

-- Q5 contacts count (same filters as Q1, matching the route's count query)
EXPLAIN QUERY PLAN
SELECT COUNT(*) AS n FROM contacts c LEFT JOIN companies co ON co.id = c.company_id
WHERE c.owner_sub = 'local-user';

-- Q6 companies list, no search
EXPLAIN QUERY PLAN
SELECT co.*,
  (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.owner_sub = co.owner_sub) AS contact_count,
  (SELECT COUNT(*) FROM deals d WHERE d.company_id = co.id AND d.owner_sub = co.owner_sub AND d.stage NOT IN ('won','lost')) AS deal_count,
  (SELECT COALESCE(SUM(value),0) FROM deals d WHERE d.company_id = co.id AND d.owner_sub = co.owner_sub AND d.stage NOT IN ('won','lost')) AS open_value
FROM companies co WHERE co.owner_sub = 'local-user' ORDER BY co.name ASC LIMIT 200;

-- Q7 companies list, search
EXPLAIN QUERY PLAN
SELECT co.*,
  (SELECT COUNT(*) FROM contacts c WHERE c.company_id = co.id AND c.owner_sub = co.owner_sub) AS contact_count
FROM companies co WHERE co.owner_sub = 'local-user' AND (co.name LIKE '%Company 42%' OR co.domain LIKE '%Company 42%' OR co.industry LIKE '%Company 42%')
ORDER BY co.name ASC LIMIT 200;

-- Q8 deals list (kanban + list)
EXPLAIN QUERY PLAN
SELECT d.*, co.name AS company_name,
  CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name, ct.hue AS contact_hue
FROM deals d
LEFT JOIN companies co ON co.id = d.company_id AND co.owner_sub = d.owner_sub
LEFT JOIN contacts ct ON ct.id = d.contact_id AND ct.owner_sub = d.owner_sub
WHERE d.owner_sub = 'local-user' ORDER BY d.stage, d.position ASC, d.updated_at DESC LIMIT 500;

-- Q9 tasks list
EXPLAIN QUERY PLAN
SELECT t.*,
  CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name, d.title AS deal_title
FROM tasks t
LEFT JOIN contacts ct ON ct.id = t.contact_id AND ct.owner_sub = t.owner_sub
LEFT JOIN deals d ON d.id = t.deal_id AND d.owner_sub = t.owner_sub
WHERE t.owner_sub = 'local-user'
ORDER BY t.done_at IS NOT NULL, t.due_at IS NULL, t.due_at ASC, t.created_at DESC LIMIT 300;

-- Q10 global search: contacts
EXPLAIN QUERY PLAN
SELECT id, first_name, last_name, email, hue FROM contacts
WHERE owner_sub = 'local-user' AND (first_name || ' ' || last_name LIKE '%Last42%' OR email LIKE '%Last42%')
ORDER BY last_activity_at DESC LIMIT 5;

-- Q11 global search: companies
EXPLAIN QUERY PLAN
SELECT id, name, domain, hue FROM companies WHERE owner_sub = 'local-user' AND name LIKE '%Company 42%' ORDER BY name LIMIT 5;

-- Q12 global search: deals
EXPLAIN QUERY PLAN
SELECT id, title, stage, value FROM deals WHERE owner_sub = 'local-user' AND title LIKE '%Deal 42%' ORDER BY updated_at DESC LIMIT 5;

-- Q13 overview: pipeline value
EXPLAIN QUERY PLAN
SELECT COALESCE(SUM(value),0) AS v FROM deals WHERE owner_sub = 'local-user' AND stage NOT IN ('won','lost');

-- Q14 overview: won this month
EXPLAIN QUERY PLAN
SELECT COALESCE(SUM(value),0) AS v FROM deals WHERE owner_sub = 'local-user' AND stage = 'won' AND close_date >= '2023-10-01';

-- Q15 overview: stage totals
EXPLAIN QUERY PLAN
SELECT stage, COUNT(*) AS n, COALESCE(SUM(value),0) AS v FROM deals WHERE owner_sub = 'local-user' GROUP BY stage;

-- Q16 overview: revenue series (6 months)
EXPLAIN QUERY PLAN
SELECT substr(close_date, 1, 7) AS ym, COALESCE(SUM(value),0) AS v FROM deals
WHERE owner_sub = 'local-user' AND stage = 'won' AND close_date >= '2023-05-01' GROUP BY ym ORDER BY ym;

-- Q17 overview: recent activity
EXPLAIN QUERY PLAN
SELECT a.*, CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name, d.title AS deal_title
FROM activities a
LEFT JOIN contacts ct ON ct.id = a.contact_id AND ct.owner_sub = a.owner_sub
LEFT JOIN deals d ON d.id = a.deal_id AND d.owner_sub = a.owner_sub
WHERE a.owner_sub = 'local-user' ORDER BY a.created_at DESC LIMIT 8;

-- Q18 overview: upcoming tasks
EXPLAIN QUERY PLAN
SELECT t.*, CASE WHEN ct.id IS NULL THEN NULL ELSE ct.first_name || ' ' || ct.last_name END AS contact_name
FROM tasks t LEFT JOIN contacts ct ON ct.id = t.contact_id AND ct.owner_sub = t.owner_sub
WHERE t.owner_sub = 'local-user' AND t.done_at IS NULL ORDER BY t.due_at IS NULL, t.due_at ASC LIMIT 6;

-- Q19 overview: new contacts in 30 days
EXPLAIN QUERY PLAN
SELECT COUNT(*) AS n FROM contacts WHERE owner_sub = 'local-user' AND created_at >= 1690000000000;

-- Q20 overview: tasks due in 24h
EXPLAIN QUERY PLAN
SELECT COUNT(*) AS n FROM tasks WHERE owner_sub = 'local-user' AND done_at IS NULL AND due_at IS NOT NULL AND due_at <= 1700000000000;

-- Q21 contact detail: activity timeline
EXPLAIN QUERY PLAN
SELECT a.* FROM activities a WHERE a.owner_sub = 'local-user' AND a.contact_id = 'ct-42' ORDER BY a.created_at DESC LIMIT 50;

-- Q22 company detail: contacts
EXPLAIN QUERY PLAN
SELECT c.* FROM contacts c WHERE c.owner_sub = 'local-user' AND c.company_id = 'co-42' ORDER BY c.last_activity_at DESC;
