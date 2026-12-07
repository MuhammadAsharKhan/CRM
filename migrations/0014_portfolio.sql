-- Portfolio polish: remember that the owner closed the getting-started card.
--
-- The card itself is derived from real data (a company, a contact, a deal, a
-- teammate, a mail provider, a form); only the dismissal needs storing, and once
-- it is stored the card never returns for that workspace.

ALTER TABLE workspaces ADD COLUMN checklist_dismissed_at INTEGER;
