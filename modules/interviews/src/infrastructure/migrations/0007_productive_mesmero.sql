CREATE TABLE "interviews"."round_plans" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"job_id" uuid,
	"rounds" jsonb NOT NULL,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "round_plans_job_key" UNIQUE NULLS NOT DISTINCT("workspace_id","job_id"),
	CONSTRAINT "round_plans_rounds_check" CHECK (jsonb_typeof("interviews"."round_plans"."rounds") = 'array' and jsonb_array_length("interviews"."round_plans"."rounds") between 1 and 10)
);
--> statement-breakpoint
ALTER TABLE "interviews"."round_plans" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interviews"."interview" DROP CONSTRAINT "interview_round_check";--> statement-breakpoint
-- Hand-edited (AIV-P2-095): the three fixed rounds become numbers on the job's plan. A type rewrite, not an UPDATE, so
-- row-level security never has to be lifted to convert existing rows (AGENTS.md 1.4).
ALTER TABLE "interviews"."interview" ALTER COLUMN "round" SET DATA TYPE integer USING (CASE "round" WHEN 'structured_screen' THEN 1 WHEN 'evidence_defence' THEN 2 WHEN 'panel' THEN 3 END);--> statement-breakpoint
ALTER TABLE "interviews"."interview" ADD COLUMN "round_name" text;--> statement-breakpoint
ALTER TABLE "interviews"."interview" ADD COLUMN "round_format" text;--> statement-breakpoint
ALTER TABLE "interviews"."interview" ADD CONSTRAINT "interview_round_format_check" CHECK ("interviews"."interview"."round_format" in ('video_call', 'phone', 'in_person'));--> statement-breakpoint
ALTER TABLE "interviews"."interview" ADD CONSTRAINT "interview_round_check" CHECK ("interviews"."interview"."round" between 1 and 10);--> statement-breakpoint
CREATE POLICY "round_plans_tenant_isolation" ON "interviews"."round_plans" AS PERMISSIVE FOR ALL TO public USING ("interviews"."round_plans"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("interviews"."round_plans"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);