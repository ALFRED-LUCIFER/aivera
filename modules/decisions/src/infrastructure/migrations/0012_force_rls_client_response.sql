-- Custom migration (drizzle-kit generate --custom), AIV-P2-014: Drizzle emits ENABLE but not FORCE row-level security
-- (ADR-005). The client's choices are written once with the link's responded_at: the app may insert and read them, never
-- change or delete them, and may set responded_at besides the columns 0010 granted.
ALTER TABLE "decisions"."client_response" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "decisions"."client_response" FROM aivera_app;
--> statement-breakpoint
GRANT UPDATE (responded_at) ON "decisions"."pack_share" TO aivera_app;
--> statement-breakpoint
-- The demo seed's reset deletes the choices before the links they hang on.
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
