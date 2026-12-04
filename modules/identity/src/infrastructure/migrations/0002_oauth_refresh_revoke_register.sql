CREATE TABLE "identity"."oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "identity"."oauth_refresh_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"grant_id" uuid NOT NULL,
	"used_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "identity"."oauth_grant" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "identity"."oauth_refresh_token" ADD CONSTRAINT "oauth_refresh_token_grant_id_oauth_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "identity"."oauth_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_refresh_token_grant_id" ON "identity"."oauth_refresh_token" USING btree ("grant_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_refresh_token_one_live" ON "identity"."oauth_refresh_token" USING btree ("grant_id") WHERE "identity"."oauth_refresh_token"."used_at" is null;