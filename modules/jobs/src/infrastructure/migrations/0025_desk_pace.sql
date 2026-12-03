ALTER TABLE "jobs"."job" ADD COLUMN "stage_changed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs"."job" ADD COLUMN "closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs"."job" ADD COLUMN "next_deadline_on" date;--> statement-breakpoint
ALTER TABLE "jobs"."job" ADD COLUMN "next_deadline_kind" text;--> statement-breakpoint
ALTER TABLE "jobs"."rubric_version" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "jobs"."job" ADD CONSTRAINT "job_next_deadline_check" CHECK (("jobs"."job"."next_deadline_on" is null and "jobs"."job"."next_deadline_kind" is null) or ("jobs"."job"."next_deadline_on" is not null and "jobs"."job"."next_deadline_kind" is not null and "jobs"."job"."next_deadline_kind" in ('shortlist', 'decision')));