CREATE TABLE "identity"."oauth_grant" (
	"id" uuid PRIMARY KEY NOT NULL,
	"user_id" uuid NOT NULL,
	"client_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"resource" text NOT NULL,
	"code_challenge" text NOT NULL,
	"code_hash" text NOT NULL,
	"code_expires_at" timestamp with time zone NOT NULL,
	"code_used_at" timestamp with time zone,
	"access_token_hash" text,
	"access_token_expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_grant_code_hash_unique" UNIQUE("code_hash"),
	CONSTRAINT "oauth_grant_access_token_hash_unique" UNIQUE("access_token_hash"),
	CONSTRAINT "oauth_grant_token_after_code" CHECK ("identity"."oauth_grant"."access_token_hash" is null or ("identity"."oauth_grant"."code_used_at" is not null and "identity"."oauth_grant"."access_token_expires_at" is not null))
);
--> statement-breakpoint
ALTER TABLE "identity"."oauth_grant" ADD CONSTRAINT "oauth_grant_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "identity"."user"("id") ON DELETE no action ON UPDATE no action;