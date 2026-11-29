-- Custom migration (drizzle-kit generate --custom), AIV-P1-174: Drizzle emits ENABLE but not FORCE row-level security
-- (ADR-005). The recruiter's note and a member's facts are edited in place: the app may insert and update them, never
-- delete them.
ALTER TABLE "decisions"."pack_note" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "decisions"."member_facts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "decisions"."pack_note" FROM aivera_app;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON "decisions"."member_facts" FROM aivera_app;
--> statement-breakpoint
-- The demo seed's reset (0006) deletes the new rows first, or their foreign keys would refuse the pack's delete.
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
  DELETE FROM "decisions"."member_facts" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_note" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."decision" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."member_summary" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack_member" WHERE workspace_id = p_workspace_id;
  DELETE FROM "decisions"."pack" WHERE workspace_id = p_workspace_id;
  RETURN true;
END
$$;
