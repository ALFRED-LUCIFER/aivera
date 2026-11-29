-- Idempotent grants re-applied after every migrate (packages/db/src/migrate.ts), run as the migrator, which owns the
-- tables. The upload portal (AIV-P1-041) finds a link's workspace as aivera_public: the hash, workspace, request and
-- expiry of evidence.portal_token and nothing else in this schema. Everything the page shows is then read in that
-- workspace's scoped transaction as aivera_app. The role is created outside migrations (local
-- packages/db/sql/roles.sql, Azure infra/sql/bootstrap-roles.sql), so until it exists this grants nothing.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'aivera_public') THEN
    -- Revoke first, so this file is the whole set: a column taken off the list loses its grant.
    REVOKE ALL ON evidence.portal_token FROM aivera_public;
    GRANT USAGE ON SCHEMA evidence TO aivera_public;
    GRANT SELECT (token_hash, workspace_id, request_id, expires_at) ON evidence.portal_token TO aivera_public;
  END IF;
END $$;
