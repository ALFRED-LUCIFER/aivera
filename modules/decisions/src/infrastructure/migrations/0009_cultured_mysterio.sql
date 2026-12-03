CREATE TABLE "decisions"."hire" (
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "hire_pkey" PRIMARY KEY("workspace_id","pack_id","candidate_id"),
	CONSTRAINT "hire_job_candidate_unique" UNIQUE("workspace_id","job_id","candidate_id"),
	CONSTRAINT "hire_note_check" CHECK (btrim("decisions"."hire"."note") <> '' and char_length("decisions"."hire"."note") <= 1000)
);
--> statement-breakpoint
ALTER TABLE "decisions"."hire" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions"."hire" ADD CONSTRAINT "hire_decision_fk" FOREIGN KEY ("workspace_id","pack_id","candidate_id") REFERENCES "decisions"."decision"("workspace_id","pack_id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "hire_tenant_isolation" ON "decisions"."hire" AS PERMISSIVE FOR ALL TO public USING ("decisions"."hire"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("decisions"."hire"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);