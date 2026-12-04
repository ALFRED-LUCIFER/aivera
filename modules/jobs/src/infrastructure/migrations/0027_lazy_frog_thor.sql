ALTER TABLE "jobs"."job" ALTER COLUMN "stage_changed_at" SET DEFAULT now();--> statement-breakpoint
ALTER TABLE "jobs"."job" ALTER COLUMN "stage_changed_at" SET NOT NULL;