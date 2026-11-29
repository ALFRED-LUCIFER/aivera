-- One-off, owner only, with Medvya's recorded agreement (AIV-P1-129, docs/runbooks/retire-legacy-dev.md):
-- removes Credalent's four roles from the shared Medvya dev server after the aivera database is dropped.
-- Run with: sh infra/scripts/bootstrap-db.sh rg-medvya-dev-in dev psql-medvya-dev-3afs7i infra/sql/drop-aivera-roles.sql
-- IF EXISTS so a rerun after a partial run finishes cleanly. Fails loudly if a role still owns or holds anything.
DROP ROLE IF EXISTS aivera_public;
DROP ROLE IF EXISTS aivera_relay;
DROP ROLE IF EXISTS aivera_app;
DROP ROLE IF EXISTS aivera_migrator;
-- Evidence: expect zero rows.
SELECT rolname FROM pg_roles WHERE rolname LIKE 'aivera\_%';
