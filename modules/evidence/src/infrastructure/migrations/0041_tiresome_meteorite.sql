CREATE TABLE "evidence"."portal_submission" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"competency_id" uuid NOT NULL,
	CONSTRAINT "portal_submission_pkey" PRIMARY KEY("workspace_id","source_id","competency_id")
);
--> statement-breakpoint
ALTER TABLE "evidence"."portal_submission" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence"."request" ADD COLUMN "ingested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence"."portal_submission" ADD CONSTRAINT "portal_submission_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "evidence"."request"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence"."portal_submission" ADD CONSTRAINT "portal_submission_source_fk" FOREIGN KEY ("workspace_id","source_id","candidate_id") REFERENCES "evidence"."source"("workspace_id","id","candidate_id") ON DELETE cascade ON UPDATE cascade;--> statement-breakpoint
CREATE INDEX "portal_submission_request_idx" ON "evidence"."portal_submission" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE POLICY "portal_submission_tenant_isolation" ON "evidence"."portal_submission" AS PERMISSIVE FOR ALL TO public USING ("evidence"."portal_submission"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("evidence"."portal_submission"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);