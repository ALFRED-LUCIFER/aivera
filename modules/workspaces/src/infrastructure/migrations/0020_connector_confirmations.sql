CREATE TABLE "workspaces"."connector_confirmations" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"tool" text NOT NULL,
	"input_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "workspaces"."connector_confirmations" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "workspaces"."connector_confirmations" ADD CONSTRAINT "connector_confirmations_workspace_id_workspace_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"."workspace"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "connector_confirmations_tenant_isolation" ON "workspaces"."connector_confirmations" AS PERMISSIVE FOR ALL TO public USING ("workspaces"."connector_confirmations"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("workspaces"."connector_confirmations"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);