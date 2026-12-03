CREATE TABLE "interviews"."candidate_consents" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"transcription" boolean NOT NULL,
	"challenges" boolean NOT NULL,
	"extra_time" boolean NOT NULL,
	"wording_version" text NOT NULL,
	"answered_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
ALTER TABLE "interviews"."candidate_consents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interviews"."transcript_lines" (
	"transcript_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"workspace_id" uuid NOT NULL,
	"role" text NOT NULL,
	"start_ms" integer NOT NULL,
	"end_ms" integer NOT NULL,
	"text" text NOT NULL,
	CONSTRAINT "transcript_lines_transcript_id_sequence_pk" PRIMARY KEY("transcript_id","sequence"),
	CONSTRAINT "transcript_lines_role_check" CHECK ("interviews"."transcript_lines"."role" in ('candidate', 'interviewer', 'other', 'unclear')),
	CONSTRAINT "transcript_lines_text_check" CHECK (char_length("interviews"."transcript_lines"."text") between 1 and 4000),
	CONSTRAINT "transcript_lines_offsets_check" CHECK ("interviews"."transcript_lines"."start_ms" >= 0 and "interviews"."transcript_lines"."end_ms" >= "interviews"."transcript_lines"."start_ms")
);
--> statement-breakpoint
ALTER TABLE "interviews"."transcript_lines" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "interviews"."transcripts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"source" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"purge_after" timestamp with time zone NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "transcripts_workspace_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "transcripts_source_check" CHECK ("interviews"."transcripts"."source" in ('upload', 'teams'))
);
--> statement-breakpoint
ALTER TABLE "interviews"."transcripts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "interviews"."candidate_consents" ADD CONSTRAINT "candidate_consents_interview_fk" FOREIGN KEY ("workspace_id","interview_id") REFERENCES "interviews"."interview"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews"."transcript_lines" ADD CONSTRAINT "transcript_lines_transcript_fk" FOREIGN KEY ("workspace_id","transcript_id") REFERENCES "interviews"."transcripts"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "interviews"."transcripts" ADD CONSTRAINT "transcripts_interview_fk" FOREIGN KEY ("workspace_id","interview_id") REFERENCES "interviews"."interview"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "candidate_consents_interview_idx" ON "interviews"."candidate_consents" USING btree ("workspace_id","interview_id","answered_at");--> statement-breakpoint
CREATE INDEX "transcripts_interview_idx" ON "interviews"."transcripts" USING btree ("workspace_id","interview_id","created_at");--> statement-breakpoint
CREATE INDEX "transcripts_purge_idx" ON "interviews"."transcripts" USING btree ("workspace_id","purge_after") WHERE "interviews"."transcripts"."purged_at" is null;--> statement-breakpoint
CREATE POLICY "candidate_consents_tenant_isolation" ON "interviews"."candidate_consents" AS PERMISSIVE FOR ALL TO public USING ("interviews"."candidate_consents"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("interviews"."candidate_consents"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "transcript_lines_tenant_isolation" ON "interviews"."transcript_lines" AS PERMISSIVE FOR ALL TO public USING ("interviews"."transcript_lines"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("interviews"."transcript_lines"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "transcripts_tenant_isolation" ON "interviews"."transcripts" AS PERMISSIVE FOR ALL TO public USING ("interviews"."transcripts"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("interviews"."transcripts"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);