CREATE TABLE "candidates"."deletion_request" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"requested_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "candidates"."deletion_request" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "deletion_request_candidate_key" ON "candidates"."deletion_request" USING btree ("workspace_id","candidate_id");--> statement-breakpoint
CREATE POLICY "deletion_request_tenant_isolation" ON "candidates"."deletion_request" AS PERMISSIVE FOR ALL TO public USING ("candidates"."deletion_request"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("candidates"."deletion_request"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);