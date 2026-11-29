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
-- identities and members of the group role. The apps' connection URLs send `role=<group>` at connection start, so every
-- session runs as the group role exactly as before (modules/web.bicep, worker.bicep, database.bicep).
-- The isolation boundary is CONNECT: granted on each database to that environment's login roles only, never to a group.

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

SELECT format('GRANT %I TO %I WITH INHERIT TRUE, SET TRUE', g, :'db' || '_' || l)
FROM (VALUES ('aivera_migrator', 'migrator'), ('aivera_app', 'app'), ('aivera_relay', 'relay')) AS v (g, l)
WHERE NOT pg_has_role(:'db' || '_' || l, g, 'MEMBER')
\gexec

-- B1ms allows 50 connections, a few reserved by Azure; two environments at 15 + 2 + 2 stay under it.
-- shortcut: the web app's pool is 10 per replica, so a third web replica in one environment hits its limit; raise the
-- limits with the server's size (postgresSku) when an environment needs more than two web replicas.
SELECT format('ALTER ROLE %I CONNECTION LIMIT %s', :'db' || '_' || l, n)
FROM (VALUES ('app', 15), ('relay', 2), ('migrator', 2)) AS v (l, n)
\gexec

REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CREATE, TEMPORARY ON DATABASE :"db" TO aivera_migrator;
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', :'db', :'db' || '_' || l)
FROM unnest(ARRAY['migrator', 'app', 'relay']) AS l
\gexec

-- Evidence: no superuser, no BYPASSRLS, no CREATEROLE, and the databases each role can connect to. Each login role must
-- list its own database (and "postgres", which holds no data) only; a group role must list none but "postgres".
SELECT r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole,
       array_agg(d.datname ORDER BY d.datname) FILTER (WHERE has_database_privilege(r.rolname, d.datname, 'CONNECT'))
         AS can_connect_to
FROM pg_roles r CROSS JOIN pg_database d
WHERE (r.rolname LIKE 'aivera\_%' OR r.rolname LIKE 'credalent\_%') AND NOT d.datistemplate
GROUP BY r.rolname, r.rolsuper, r.rolbypassrls, r.rolcreaterole
ORDER BY r.rolname;

-- pgvector (AIV-P0-030), in the environment's database: allow-listed in azure.extensions (modules/network.bicep) but not
-- a trusted extension, so only a member of azure_pg_admin (the Entra admin running this) may create it.
\connect :db
CREATE EXTENSION IF NOT EXISTS vector;
