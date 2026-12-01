CREATE TABLE "assessment"."interview_outcome" (
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"scorecard_id" uuid NOT NULL,
	"prior_snapshot_id" uuid NOT NULL,
	"competency_id" uuid NOT NULL,
	"rating" text NOT NULL,
	"prior_strength" text,
	"outcome" text,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "interview_outcome_workspace_id_scorecard_id_competency_id_pk" PRIMARY KEY("workspace_id","scorecard_id","competency_id"),
	CONSTRAINT "interview_outcome_rating_check" CHECK ("assessment"."interview_outcome"."rating" in ('not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown')),
	CONSTRAINT "interview_outcome_outcome_check" CHECK ("assessment"."interview_outcome"."outcome" in ('confirmed', 'contradicted', 'new_evidence'))
);
--> statement-breakpoint
ALTER TABLE "assessment"."interview_outcome" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "assessment"."interview_outcome" ADD CONSTRAINT "interview_outcome_prior_snapshot_id_result_id_fk" FOREIGN KEY ("prior_snapshot_id") REFERENCES "assessment"."result"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "interview_outcome_created_idx" ON "assessment"."interview_outcome" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE POLICY "interview_outcome_tenant_isolation" ON "assessment"."interview_outcome" AS PERMISSIVE FOR ALL TO public USING ("assessment"."interview_outcome"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("assessment"."interview_outcome"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);