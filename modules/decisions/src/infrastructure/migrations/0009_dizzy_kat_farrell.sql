CREATE TABLE "decisions"."pack_share" (
	"id" uuid PRIMARY KEY NOT NULL,
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"client_name" text NOT NULL,
	"client_email" text NOT NULL,
	"view" jsonb NOT NULL,
	"shared_by" uuid NOT NULL,
	"shared_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"revoked_by" uuid,
	"last_opened_at" timestamp with time zone,
	CONSTRAINT "pack_share_workspace_id_key" UNIQUE("workspace_id","id"),
	CONSTRAINT "pack_share_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "pack_share_token_hash_check" CHECK ("decisions"."pack_share"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pack_share_client_name_check" CHECK (btrim("decisions"."pack_share"."client_name") <> '' and char_length("decisions"."pack_share"."client_name") <= 120),
	CONSTRAINT "pack_share_client_email_check" CHECK (char_length("decisions"."pack_share"."client_email") between 3 and 254),
	CONSTRAINT "pack_share_expiry_check" CHECK ("decisions"."pack_share"."expires_at" > "decisions"."pack_share"."shared_at"),
	CONSTRAINT "pack_share_revoked_check" CHECK (("decisions"."pack_share"."revoked_at" is null) = ("decisions"."pack_share"."revoked_by" is null))
);
--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions"."pack_share" ADD CONSTRAINT "pack_share_pack_fk" FOREIGN KEY ("workspace_id","pack_id") REFERENCES "decisions"."pack"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "pack_share_tenant_isolation" ON "decisions"."pack_share" AS PERMISSIVE FOR ALL TO public USING ("decisions"."pack_share"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("decisions"."pack_share"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "pack_share_public_read" ON "decisions"."pack_share" AS PERMISSIVE FOR SELECT TO public USING (current_user = 'aivera_public' and "decisions"."pack_share"."token_hash" = nullif(current_setting('app.pack_share_token_hash', true), ''));