-- Custom migration (drizzle-kit generate --custom), AIV-P2-032: Drizzle emits ENABLE but not FORCE row-level security
-- (ADR-005). A recorded hire is append-only, as its audit entry is.
ALTER TABLE "decisions"."hire" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "decisions"."hire" FROM aivera_app;
--> statement-breakpoint
-- The demo seed's reset (0006, 0008, 0010, 0012) deletes the hires first, or their foreign key would refuse the decisions' delete.
CREATE OR REPLACE FUNCTION "decisions"."purge_synthetic_packs"(p_workspace_id uuid)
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
  DELETE FROM "decisions"."hire" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."client_response" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_share" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."member_facts" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_note" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."decision" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."member_summary" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_member" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack" WHERE workspace_id = p_workspace_id;
  RETURN true;
END
$$;
