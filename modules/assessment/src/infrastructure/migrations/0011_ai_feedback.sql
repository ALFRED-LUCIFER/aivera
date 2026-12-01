CREATE TABLE "assessment"."ai_feedback" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"subject_kind" text NOT NULL,
	"subject_id" text NOT NULL,
	"template_version" text,
	"deployment" text,
	"verdict" text NOT NULL,
	"reason_code" text,
	"actor_id" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ai_feedback_subject_kind_check" CHECK ("assessment"."ai_feedback"."subject_kind" in ('ranking', 'explanation', 'suggested_question', 'proposed_change')),
	CONSTRAINT "ai_feedback_verdict_check" CHECK ("assessment"."ai_feedback"."verdict" in ('helpful', 'not_helpful', 'corrected')),
	CONSTRAINT "ai_feedback_reason_check" CHECK (("assessment"."ai_feedback"."verdict" = 'helpful') = ("assessment"."ai_feedback"."reason_code" is null)),
	CONSTRAINT "ai_feedback_reason_code_check" CHECK ("assessment"."ai_feedback"."reason_code" in ('wrong_evidence_cited', 'missed_evidence', 'claim_treated_as_evidence', 'evidence_undervalued', 'wrong_competency', 'not_relevant_to_job', 'unclear', 'factually_wrong', 'other'))
);
--> statement-breakpoint
ALTER TABLE "assessment"."ai_feedback" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE UNIQUE INDEX "ai_feedback_subject_actor_idx" ON "assessment"."ai_feedback" USING btree ("workspace_id","subject_kind","subject_id","actor_id");--> statement-breakpoint
CREATE POLICY "ai_feedback_tenant_isolation" ON "assessment"."ai_feedback" AS PERMISSIVE FOR ALL TO public USING ("assessment"."ai_feedback"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("assessment"."ai_feedback"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);