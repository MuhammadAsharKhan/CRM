-- Referential-integrity check. The schema uses no foreign keys (see
-- docs/decisions.md D-003), so these queries are the safety net: every count
-- must be 0 after normal operation.
--
--   npx wrangler d1 execute crm --local --json --file=scripts/dev/orphan-check.sql
--   npm run check:orphans            (local)
--   npm run check:orphans:remote     (deployed database)

SELECT 'contacts -> companies' AS check_name, COUNT(*) AS orphaned
FROM contacts c LEFT JOIN companies co ON co.id = c.company_id AND co.owner_sub = c.owner_sub
WHERE c.company_id IS NOT NULL AND co.id IS NULL;

SELECT 'deals -> contacts' AS check_name, COUNT(*) AS orphaned
FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id AND c.owner_sub = d.owner_sub
WHERE d.contact_id IS NOT NULL AND c.id IS NULL;

SELECT 'deals -> companies' AS check_name, COUNT(*) AS orphaned
FROM deals d LEFT JOIN companies co ON co.id = d.company_id AND co.owner_sub = d.owner_sub
WHERE d.company_id IS NOT NULL AND co.id IS NULL;

SELECT 'activities -> contacts' AS check_name, COUNT(*) AS orphaned
FROM activities a LEFT JOIN contacts c ON c.id = a.contact_id AND c.owner_sub = a.owner_sub
WHERE a.contact_id IS NOT NULL AND c.id IS NULL;

SELECT 'activities -> deals' AS check_name, COUNT(*) AS orphaned
FROM activities a LEFT JOIN deals d ON d.id = a.deal_id AND d.owner_sub = a.owner_sub
WHERE a.deal_id IS NOT NULL AND d.id IS NULL;

SELECT 'activities -> companies' AS check_name, COUNT(*) AS orphaned
FROM activities a LEFT JOIN companies co ON co.id = a.company_id AND co.owner_sub = a.owner_sub
WHERE a.company_id IS NOT NULL AND co.id IS NULL;

SELECT 'tasks -> contacts' AS check_name, COUNT(*) AS orphaned
FROM tasks t LEFT JOIN contacts c ON c.id = t.contact_id AND c.owner_sub = t.owner_sub
WHERE t.contact_id IS NOT NULL AND c.id IS NULL;

SELECT 'tasks -> deals' AS check_name, COUNT(*) AS orphaned
FROM tasks t LEFT JOIN deals d ON d.id = t.deal_id AND d.owner_sub = t.owner_sub
WHERE t.deal_id IS NOT NULL AND d.id IS NULL;

SELECT 'files -> contacts' AS check_name, COUNT(*) AS orphaned
FROM files f LEFT JOIN contacts c ON c.id = f.contact_id AND c.owner_sub = f.owner_sub
WHERE f.contact_id IS NOT NULL AND c.id IS NULL;

SELECT 'files -> deals' AS check_name, COUNT(*) AS orphaned
FROM files f LEFT JOIN deals d ON d.id = f.deal_id AND d.owner_sub = f.owner_sub
WHERE f.deal_id IS NOT NULL AND d.id IS NULL;

SELECT 'files -> companies' AS check_name, COUNT(*) AS orphaned
FROM files f LEFT JOIN companies co ON co.id = f.company_id AND co.owner_sub = f.owner_sub
WHERE f.company_id IS NOT NULL AND co.id IS NULL;

SELECT 'files -> object keys' AS check_name, COUNT(*) AS orphaned
FROM files f WHERE f.key IS NULL OR f.key = '';
