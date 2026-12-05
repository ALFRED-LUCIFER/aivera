CREATE TABLE "intake"."upload_links" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "upload_links_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "upload_links_token_hash_check" CHECK ("intake"."upload_links"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
ALTER TABLE "intake"."upload_links" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "upload_links_tenant_isolation" ON "intake"."upload_links" AS PERMISSIVE FOR ALL TO public USING ("intake"."upload_links"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("intake"."upload_links"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);