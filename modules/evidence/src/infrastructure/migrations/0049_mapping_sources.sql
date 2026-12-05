ALTER TABLE "evidence"."mapping" ADD COLUMN "sources" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "evidence"."mapping" ADD COLUMN "digest" text;