CREATE SCHEMA "assistant";
--> statement-breakpoint
CREATE TABLE "assistant"."proposal" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"action" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	CONSTRAINT "proposal_expiry_check" CHECK ("assistant"."proposal"."expires_at" > "assistant"."proposal"."created_at")
);
--> statement-breakpoint
ALTER TABLE "assistant"."proposal" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "assistant"."turn" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"page" text NOT NULL,
	"question" text NOT NULL,
	"answer" jsonb NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "turn_question_check" CHECK (btrim("assistant"."turn"."question") <> '' and char_length("assistant"."turn"."question") <= 500)
);
--> statement-breakpoint
ALTER TABLE "assistant"."turn" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "proposal_workspace_created_idx" ON "assistant"."proposal" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "turn_workspace_created_idx" ON "assistant"."turn" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE POLICY "proposal_tenant_isolation" ON "assistant"."proposal" AS PERMISSIVE FOR ALL TO public USING ("assistant"."proposal"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("assistant"."proposal"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "turn_tenant_isolation" ON "assistant"."turn" AS PERMISSIVE FOR ALL TO public USING ("assistant"."turn"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("assistant"."turn"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);