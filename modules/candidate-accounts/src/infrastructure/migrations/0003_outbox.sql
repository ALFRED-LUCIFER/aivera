CREATE TABLE "candidate_accounts"."outbox" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"correlation_id" text,
	"dedupe_key" text NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone NOT NULL,
	"sent_at" timestamp with time zone,
	"candidate_account_id" uuid DEFAULT nullif(current_setting('app.candidate_account_id', true), '')::uuid NOT NULL,
	CONSTRAINT "outbox_workspace_dedupe_key" UNIQUE("workspace_id","dedupe_key")
);
--> statement-breakpoint
ALTER TABLE "candidate_accounts"."outbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "outbox_unsent_idx" ON "candidate_accounts"."outbox" USING btree ("next_attempt_at") WHERE "candidate_accounts"."outbox"."sent_at" is null;--> statement-breakpoint
CREATE POLICY "outbox_relay_read" ON "candidate_accounts"."outbox" AS PERMISSIVE FOR SELECT TO "aivera_relay" USING (true);--> statement-breakpoint
CREATE POLICY "outbox_relay_mark" ON "candidate_accounts"."outbox" AS PERMISSIVE FOR UPDATE TO "aivera_relay" USING (true) WITH CHECK (true);--> statement-breakpoint
CREATE POLICY "outbox_account_isolation" ON "candidate_accounts"."outbox" AS PERMISSIVE FOR ALL TO public USING ("candidate_accounts"."outbox"."candidate_account_id" = nullif(current_setting('app.candidate_account_id', true), '')::uuid) WITH CHECK ("candidate_accounts"."outbox"."candidate_account_id" = nullif(current_setting('app.candidate_account_id', true), '')::uuid);