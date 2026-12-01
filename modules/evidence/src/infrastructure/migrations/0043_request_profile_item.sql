CREATE TABLE "evidence"."request_profile_item" (
	"workspace_id" uuid NOT NULL,
	"request_id" uuid NOT NULL,
	"expansion_id" uuid NOT NULL,
	"link" text,
	"interview" boolean DEFAULT false NOT NULL,
	"updated_at" timestamp with time zone,
	CONSTRAINT "request_profile_item_pkey" PRIMARY KEY("workspace_id","request_id"),
	CONSTRAINT "request_profile_item_link_check" CHECK ("evidence"."request_profile_item"."link" is null or (length("evidence"."request_profile_item"."link") <= 2048 and "evidence"."request_profile_item"."link" ~ '^https?://'))
);
--> statement-breakpoint
ALTER TABLE "evidence"."request_profile_item" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "evidence"."request_profile_item" ADD CONSTRAINT "request_profile_item_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "evidence"."request"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "evidence"."request_profile_item" ADD CONSTRAINT "request_profile_item_expansion_fk" FOREIGN KEY ("workspace_id","expansion_id") REFERENCES "evidence"."profile_expansion"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "request_profile_item_tenant_isolation" ON "evidence"."request_profile_item" AS PERMISSIVE FOR ALL TO public USING ("evidence"."request_profile_item"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("evidence"."request_profile_item"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);