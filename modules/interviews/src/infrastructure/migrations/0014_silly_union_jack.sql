CREATE TABLE "interviews"."guides" (
	"interview_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"status" text NOT NULL,
	"gaps" jsonb NOT NULL,
	"prompt_version" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "guides_status_check" CHECK ("interviews"."guides"."status" in ('ready', 'no_gaps', 'failed')),
	CONSTRAINT "guides_ready_check" CHECK (("interviews"."guides"."status" = 'ready') = (jsonb_array_length("interviews"."guides"."gaps") > 0 and "interviews"."guides"."prompt_version" is not null))
);
--> statement-breakpoint
ALTER TABLE "interviews"."guides" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interviews"."guides" ADD CONSTRAINT "guides_interview_fk" FOREIGN KEY ("workspace_id","interview_id") REFERENCES "interviews"."interview"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "guides_tenant_isolation" ON "interviews"."guides" AS PERMISSIVE FOR ALL TO public USING ("interviews"."guides"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("interviews"."guides"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);