-- Ephemeral witnesses only. No login, password, session or device data is imported.
CREATE ROLE drill_reader NOLOGIN NOBYPASSRLS;
CREATE ROLE drill_member NOLOGIN IN ROLE drill_reader;
CREATE ROLE drill_outsider NOLOGIN IN ROLE drill_reader;
CREATE TABLE drill_identity (principal name PRIMARY KEY, actor text NOT NULL REFERENCES region_accounts(actor));
INSERT INTO drill_identity
  SELECT 'drill_member', a.actor FROM region_accounts a LEFT JOIN region_projects p ON p.owner=a.actor
  LEFT JOIN region_messages m ON m.project=p.id ORDER BY m.id NULLS LAST, p.id NULLS LAST, a.actor LIMIT 1;
ALTER TABLE drill_identity ENABLE ROW LEVEL SECURITY;
ALTER TABLE region_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE region_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE region_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY bound_role ON drill_identity FOR SELECT USING (principal = current_user);
CREATE POLICY own_identity ON region_accounts FOR SELECT USING (actor = (SELECT actor FROM drill_identity));
CREATE POLICY own_projects ON region_projects FOR SELECT USING (owner = (SELECT actor FROM drill_identity));
CREATE POLICY own_messages ON region_messages FOR SELECT USING (project IN (SELECT id FROM region_projects));
GRANT SELECT ON drill_identity, region_accounts, region_projects, region_messages TO drill_reader;

-- Compare the member's expected counts and check ownership of every visible row.
CREATE VIEW drill_visible WITH (security_invoker=true) AS
  SELECT (SELECT count(*) FROM region_accounts WHERE actor=(SELECT actor FROM drill_identity)) AS bound,
    (SELECT count(*) FROM region_accounts) AS accounts, (SELECT count(*) FROM region_projects) AS projects,
    (SELECT count(*) FROM region_messages) AS messages,
    NOT EXISTS (SELECT 1 FROM region_projects p WHERE p.owner IS DISTINCT FROM (SELECT actor FROM drill_identity)) AND
    NOT EXISTS (SELECT 1 FROM region_messages m WHERE NOT EXISTS
                (SELECT 1 FROM region_projects p WHERE p.id=m.project)) AND
    NOT has_table_privilege(current_user,'region_accounts','UPDATE') AND
    NOT has_table_privilege(current_user,'drill_identity','INSERT') AND
    NOT has_table_privilege(current_user,'region_outbox','SELECT') AND
    NOT has_table_privilege(current_user,'region_inbox','SELECT') AND
    NOT has_table_privilege(current_user,'region_work_rounds','SELECT') AS limited;
GRANT SELECT ON drill_visible TO drill_reader;
SELECT json_build_object('witness','expected','projects',count(DISTINCT p.id),'messages',count(m.id))
  FROM drill_identity i JOIN region_projects p ON i.actor=p.owner LEFT JOIN region_messages m ON m.project=p.id;
SET ROLE drill_member;
SELECT row_to_json(t) FROM (SELECT 'member' AS witness,* FROM drill_visible) t;
RESET ROLE;
SET ROLE drill_outsider;
SELECT row_to_json(t) FROM (SELECT 'outsider' AS witness,* FROM drill_visible) t;
RESET ROLE;
DELETE FROM drill_identity;
SET ROLE drill_member;
SELECT row_to_json(t) FROM (SELECT 'revoked' AS witness,* FROM drill_visible) t;
RESET ROLE;
