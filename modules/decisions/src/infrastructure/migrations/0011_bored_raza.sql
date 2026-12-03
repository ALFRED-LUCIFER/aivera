CREATE TABLE "decisions"."client_response" (
	"workspace_id" uuid NOT NULL,
	"share_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"choice" text NOT NULL,
	"feedback" text,
	CONSTRAINT "client_response_pkey" PRIMARY KEY("workspace_id","share_id","candidate_id"),
	CONSTRAINT "client_response_choice_check" CHECK ("decisions"."client_response"."choice" in ('interview', 'hold', 'pass')),
	CONSTRAINT "client_response_feedback_check" CHECK ("decisions"."client_response"."feedback" is null or (btrim("decisions"."client_response"."feedback") <> '' and char_length("decisions"."client_response"."feedback") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "decisions"."client_response" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ADD COLUMN "responded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "decisions"."client_response" ADD CONSTRAINT "client_response_share_fk" FOREIGN KEY ("workspace_id","share_id") REFERENCES "decisions"."pack_share"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "client_response_tenant_isolation" ON "decisions"."client_response" AS PERMISSIVE FOR ALL TO public USING ("decisions"."client_response"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("decisions"."client_response"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);