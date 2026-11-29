-- One-off per environment, owner only (AIV-P0-004, ADR-017 point 5): an environment's database roles on its group's
-- PostgreSQL server. infra/scripts/bootstrap-db.sh runs it as a server Entra admin, connected to the "postgres" database
-- (at the end to the environment's database, for pgvector), from inside the VNet, with psql variables app_oid, cicd_oid,
-- relay_oid and db (credalent_<env>, modules/database.bicep). The Azure counterpart of packages/db/sql/roles.sql.
-- Password sign-in is off on the server, so no password exists. Safe to rerun.
--
-- Roles are server-wide and dev and test share the server, so applied migrations' role names become NOLOGIN group roles:
--   aivera_migrator owns the schemas and runs migrations; aivera_app has data access only and is always under row-level
--   security; aivera_relay reads and marks outbox rows only (AIV-P0-014); aivera_public reads published jobs (AIV-P3-002).
-- Each environment signs in with its own login roles, credalent_<env>_migrator / _app / _relay, mapped to its own managed
-- identities and members of the group role WITH INHERIT FALSE, SET TRUE: a login holds nothing itself, and its URL sends
-- `role=<group>` at connection start, so every session runs as the group role exactly as before (modules/web.bicep,
-- worker.bicep, database.bicep). The isolation boundary is CONNECT: granted on each database to that environment's
-- logins only. Because nothing is inherited, even a stray CONNECT grant to a group role reaches no login.
-- tests/integration/src/nonprod-roles.test.ts runs this file on PostgreSQL 17.

SELECT format('CREATE ROLE %I NOLOGIN', r)
FROM unnest(ARRAY['aivera_migrator', 'aivera_app', 'aivera_relay', 'aivera_public']) AS r
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r)
\gexec
-- aivera_app enters aivera_public with SET LOCAL ROLE only, never by inheritance.
SELECT 'GRANT aivera_public TO aivera_app WITH INHERIT FALSE, SET TRUE'
WHERE NOT pg_has_role('aivera_app', 'aivera_public', 'MEMBER')
\gexec

SELECT pgaadauth_create_principal_with_oid(:'db' || '_migrator', :'cicd_oid', 'service', false, false)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'db' || '_migrator');
SELECT pgaadauth_create_principal_with_oid(:'db' || '_app', :'app_oid', 'service', false, false)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'db' || '_app');
SELECT pgaadauth_create_principal_with_oid(:'db' || '_relay', :'relay_oid', 'service', false, false)
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'db' || '_relay');

-- Also corrects a membership granted with other options (PostgreSQL 16+ updates them in place).
SELECT format('GRANT %I TO %I WITH INHERIT FALSE, SET TRUE', g, :'db' || '_' || l)
FROM (VALUES ('aivera_migrator', 'migrator'), ('aivera_app', 'app'), ('aivera_relay', 'relay')) AS v (g, l)
WHERE NOT EXISTS (
  SELECT FROM pg_auth_members m
  WHERE m.roleid = g::regrole AND m.member = (:'db' || '_' || l)::regrole AND m.set_option AND NOT m.inherit_option
)
\gexec

-- Per-login ceilings, so one environment cannot take every connection from the other (ADR-017 point 5). The app's pools
-- are 10 per web replica and 12 in the worker (apps/web/src/server/db.ts, apps/backend/worker/src/main.ts), opened on
-- demand; two environments at app_limit + 2 + 2 fit the server's max_connections (bootstrap-db.sh reads it).
SELECT format('ALTER ROLE %I CONNECTION LIMIT %s', :'db' || '_' || l, n)
FROM (VALUES ('app', :app_limit), ('relay', 2), ('migrator', 2)) AS v (l, n)
WHERE (SELECT rolconnlimit FROM pg_roles WHERE rolname = :'db' || '_' || l) <> n
\gexec

-- Every Credalent database, not only this one: a database Bicep created for the other environment keeps PostgreSQL's
-- default CONNECT for PUBLIC until its own bootstrap, and this one's logins must not reach it meanwhile.
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', datname) FROM pg_database WHERE datname LIKE 'credalent\_%'
\gexec
GRANT CREATE, TEMPORARY ON DATABASE :"db" TO aivera_migrator;
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'db' || '_' || l)
FROM unnest(ARRAY['migrator', 'app', 'relay']) AS l
\gexec

-- Stops the run (ON_ERROR_STOP) if any role is a superuser, bypasses RLS or creates roles, if a group role can connect to
-- a Credalent database, or if a login can connect to another environment's. "postgres" holds no data and stays open.
SELECT format('DO $$ BEGIN RAISE EXCEPTION %L; END $$', 'isolation check failed: ' || string_agg(problem, '; '))
FROM (
  SELECT r.rolname || ' is superuser, BYPASSRLS or CREATEROLE' AS problem
  FROM pg_roles r
  WHERE (r.rolname LIKE 'aivera\_%' OR r.rolname LIKE 'credalent\_%') AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole)
  UNION ALL
  SELECT r.rolname || ' can connect to ' || d.datname
  FROM pg_roles r CROSS JOIN pg_database d
  WHERE d.datname LIKE 'credalent\_%' AND has_database_privilege(r.rolname, d.datname, 'CONNECT')
    AND (r.rolname LIKE 'aivera\_%' OR (r.rolname LIKE 'credalent\_%' AND r.rolname NOT LIKE d.datname || '\_%'))
) AS p
HAVING count(*) > 0
\gexec

-- Evidence for the run log: each role's flags and the databases it can connect to.
SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolconnlimit,
       array_agg(d.datname ORDER BY d.datname) FILTER (WHERE has_database_privilege(r.rolname, d.datname, 'CONNECT'))
         AS can_connect_to
FROM pg_roles r CROSS JOIN pg_database d
WHERE (r.rolname LIKE 'aivera\_%' OR r.rolname LIKE 'credalent\_%') AND NOT d.datistemplate
GROUP BY r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole, r.rolconnlimit
ORDER BY r.rolname;

-- pgvector (AIV-P0-030), in the environment's database: allow-listed in azure.extensions (modules/network.bicep) but not
-- a trusted extension, so only a member of azure_pg_admin (the Entra admin running this) may create it.
\connect :db
CREATE EXTENSION IF NOT EXISTS vector;
