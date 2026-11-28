-- Custom migration (drizzle-kit generate --custom), AIV-P2-089: the demo seed's reset of decisions.*. aivera_app keeps
-- no UPDATE or DELETE on pack_member and decision (0001); it may only execute this function, which runs as its owner
-- (the migrator) and deletes only in the transaction's own workspace, and only when every pack there is synthetic.
-- FORCE ROW LEVEL SECURITY binds the owner too, so the tenant policy still applies to every delete here.
CREATE FUNCTION "decisions"."purge_synthetic_packs"(p_workspace_id uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF p_workspace_id IS DISTINCT FROM nullif(current_setting('app.workspace_id', true), '')::uuid THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM "decisions"."pack" WHERE workspace_id = p_workspace_id AND NOT synthetic) THEN
    RETURN false;
  END IF;
  DELETE FROM "decisions"."decision" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."member_summary" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_member" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack" WHERE workspace_id = p_workspace_id;
  RETURN true;
END
$$;
--> statement-breakpoint
-- Functions are executable by PUBLIC by default; only the app role may call this one.
REVOKE ALL ON FUNCTION "decisions"."purge_synthetic_packs"(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION "decisions"."purge_synthetic_packs"(uuid) TO aivera_app;
