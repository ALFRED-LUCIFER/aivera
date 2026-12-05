ALTER TABLE "decisions"."pack_share" ADD COLUMN "answer_by" date;--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ADD COLUMN "remind" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ADD COLUMN "reminder_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ADD CONSTRAINT "pack_share_remind_check" CHECK (not "decisions"."pack_share"."remind" or "decisions"."pack_share"."answer_by" is not null);--> statement-breakpoint
-- AIV-P1-268: the worker marks a link reminded; answer_by and remind are written once, with the link.
GRANT UPDATE (reminder_sent_at) ON "decisions"."pack_share" TO aivera_app;
