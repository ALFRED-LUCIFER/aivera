CREATE TABLE "candidates"."note" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"body" text,
	"created_at" timestamp with time zone NOT NULL,
	"deleted_at" timestamp with time zone,
	CONSTRAINT "note_body_check" CHECK (("candidates"."note"."deleted_at" is null and char_length(btrim("candidates"."note"."body")) between 1 and 2000) or ("candidates"."note"."deleted_at" is not null and "candidates"."note"."body" is null))
);
--> statement-breakpoint
ALTER TABLE "candidates"."note" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "candidates"."note" ADD CONSTRAINT "note_candidate_fk" FOREIGN KEY ("workspace_id","candidate_id") REFERENCES "candidates"."person"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "note_candidate_job_idx" ON "candidates"."note" USING btree ("workspace_id","candidate_id","job_id","created_at");--> statement-breakpoint
CREATE POLICY "note_tenant_isolation" ON "candidates"."note" AS PERMISSIVE FOR ALL TO public USING ("candidates"."note"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("candidates"."note"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);