-- Idempotent grants re-applied after every migrate (packages/db/src/migrate.ts), run as the migrator, which owns the
-- tables. The client shortlist page (AIV-P2-013) finds a link's workspace as aivera_public: the hash, workspace and id
-- of decisions.pack_share and nothing else in this schema. Everything the page shows is then read in that workspace's
-- scoped transaction as aivera_app. The role is created outside migrations (local packages/db/sql/roles.sql, Azure
-- infra/sql/bootstrap-roles.sql), so until it exists this grants nothing.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'aivera_public') THEN
    -- Revoke first, so this file is the whole set: a column taken off the list loses its grant.
    REVOKE ALL ON decisions.pack_share FROM aivera_public;
    GRANT USAGE ON SCHEMA decisions TO aivera_public;
    GRANT SELECT (token_hash, workspace_id, id) ON decisions.pack_share TO aivera_public;
  END IF;
END $$;
