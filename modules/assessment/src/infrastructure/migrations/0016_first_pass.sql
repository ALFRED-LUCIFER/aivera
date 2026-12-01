CREATE TABLE "assessment"."first_pass" (
	"result_id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"backed" smallint NOT NULL,
	"must_haves" jsonb NOT NULL,
	"next_step" text NOT NULL,
	"rests_on" jsonb,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "first_pass_backed_check" CHECK ("assessment"."first_pass"."backed" between 0 and 3),
	CONSTRAINT "first_pass_next_step_check" CHECK ("assessment"."first_pass"."next_step" in ('assess_fully', 'request_evidence', 'request_work_sample', 'check_before_acting'))
);
--> statement-breakpoint
ALTER TABLE "assessment"."first_pass" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assessment"."first_pass" ADD CONSTRAINT "first_pass_result_id_result_id_fk" FOREIGN KEY ("result_id") REFERENCES "assessment"."result"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "first_pass_tenant_isolation" ON "assessment"."first_pass" AS PERMISSIVE FOR ALL TO public USING ("assessment"."first_pass"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("assessment"."first_pass"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);