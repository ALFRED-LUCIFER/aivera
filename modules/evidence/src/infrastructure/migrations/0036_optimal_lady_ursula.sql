CREATE TABLE "evidence"."request_answer" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"competency_id" uuid NOT NULL,
	"link" text,
	"file_id" uuid,
	"interview" boolean NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "request_answer_pkey" PRIMARY KEY("workspace_id","request_id","competency_id"),
	CONSTRAINT "request_answer_link_check" CHECK ("evidence"."request_answer"."link" is null or (length("evidence"."request_answer"."link") <= 2048 and "evidence"."request_answer"."link" ~ '^https?://'))
);
--> statement-breakpoint
ALTER TABLE "evidence"."request_answer" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence"."request_answer" ADD CONSTRAINT "request_answer_item_fk" FOREIGN KEY ("workspace_id","request_id","competency_id") REFERENCES "evidence"."request_item"("workspace_id","request_id","competency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "portal_token_public_read" ON "evidence"."portal_token" AS PERMISSIVE FOR SELECT TO public USING (current_user = 'aivera_public' and "evidence"."portal_token"."token_hash" = nullif(current_setting('app.portal_token_hash', true), ''));--> statement-breakpoint
CREATE POLICY "request_answer_tenant_isolation" ON "evidence"."request_answer" AS PERMISSIVE FOR ALL TO public USING ("evidence"."request_answer"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("evidence"."request_answer"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);