CREATE TABLE "workspaces"."branding" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"accent" text NOT NULL,
	"logo_file_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_by" uuid NOT NULL,
	CONSTRAINT "branding_accent_check" CHECK ("workspaces"."branding"."accent" in ('teal', 'ink', 'mulberry', 'amber'))
);
--> statement-breakpoint
ALTER TABLE "workspaces"."branding" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspaces"."branding" ADD CONSTRAINT "branding_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "branding_tenant_isolation" ON "workspaces"."branding" AS PERMISSIVE FOR ALL TO public USING ("workspaces"."branding"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspaces"."branding"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);