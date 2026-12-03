ALTER TABLE "interviews"."meeting_summaries" ALTER COLUMN "text" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "interviews"."meeting_summaries" ADD COLUMN "transcript_id" uuid;--> statement-breakpoint
ALTER TABLE "interviews"."summary_proposals" ADD COLUMN "excerpt_at_ms" integer;--> statement-breakpoint
ALTER TABLE "interviews"."summary_proposals" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "interviews"."meeting_summaries" ADD CONSTRAINT "meeting_summaries_source_check" CHECK (("interviews"."meeting_summaries"."text" is null) <> ("interviews"."meeting_summaries"."transcript_id" is null));--> statement-breakpoint
ALTER TABLE "interviews"."summary_proposals" ADD CONSTRAINT "summary_proposals_note_check" CHECK ("interviews"."summary_proposals"."note" in ('led_by_interviewer', 'unclear') and "interviews"."summary_proposals"."finding" = 'not_mentioned' or "interviews"."summary_proposals"."note" is null);