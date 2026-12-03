-- Custom migration (drizzle-kit generate --custom), AIV-P2-013: Drizzle emits ENABLE but not FORCE row-level security
-- (ADR-005). A client link is never deleted by the app, and only its revocation and last open change.
ALTER TABLE "decisions"."pack_share" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "decisions"."pack_share" FROM aivera_app;
--> statement-breakpoint
GRANT UPDATE (revoked_at, revoked_by, last_opened_at) ON "decisions"."pack_share" TO aivera_app;
--> statement-breakpoint
-- The demo seed's reset (0006, 0008) deletes the links first, or their foreign key would refuse the pack's delete.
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
