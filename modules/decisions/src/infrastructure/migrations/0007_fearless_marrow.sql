CREATE TABLE "decisions"."member_facts" (
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"notice_days" integer,
	"salary_min_minor" integer,
	"salary_max_minor" integer,
	"salary_currency" text,
	"location" text,
	"languages" text[] DEFAULT '{}'::text[] NOT NULL,
	"availability" text,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "member_facts_pkey" PRIMARY KEY("workspace_id","pack_id","candidate_id"),
	CONSTRAINT "member_facts_notice_check" CHECK ("decisions"."member_facts"."notice_days" between 0 and 180),
	CONSTRAINT "member_facts_salary_check" CHECK (num_nonnulls("decisions"."member_facts"."salary_min_minor", "decisions"."member_facts"."salary_max_minor", "decisions"."member_facts"."salary_currency") in (0, 3) and ("decisions"."member_facts"."salary_min_minor" is null or ("decisions"."member_facts"."salary_min_minor" > 0 and "decisions"."member_facts"."salary_min_minor" <= "decisions"."member_facts"."salary_max_minor" and "decisions"."member_facts"."salary_currency" in ('AED', 'SAR')))),
	CONSTRAINT "member_facts_location_check" CHECK ("decisions"."member_facts"."location" = btrim("decisions"."member_facts"."location") and "decisions"."member_facts"."location" <> '' and char_length("decisions"."member_facts"."location") <= 80),
	CONSTRAINT "member_facts_languages_check" CHECK (cardinality("decisions"."member_facts"."languages") = 0 or (array_position("decisions"."member_facts"."languages", null) is null and array_to_string("decisions"."member_facts"."languages", chr(10)) ~ '^[^[:cntrl:]]{1,40}([[:cntrl:]][^[:cntrl:]]{1,40}){0,5}$')),
	CONSTRAINT "member_facts_availability_check" CHECK ("decisions"."member_facts"."availability" = btrim("decisions"."member_facts"."availability") and "decisions"."member_facts"."availability" <> '' and char_length("decisions"."member_facts"."availability") <= 120)
);
--> statement-breakpoint
ALTER TABLE "decisions"."member_facts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "decisions"."pack_note" (
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"note" text,
	"updated_by" uuid NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pack_note_pkey" PRIMARY KEY("workspace_id","pack_id"),
	CONSTRAINT "pack_note_note_check" CHECK ("decisions"."pack_note"."note" is null or ("decisions"."pack_note"."note" = btrim("decisions"."pack_note"."note") and "decisions"."pack_note"."note" <> '' and char_length("decisions"."pack_note"."note") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "decisions"."pack_note" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "decisions"."member_facts" ADD CONSTRAINT "member_facts_member_fk" FOREIGN KEY ("workspace_id","pack_id","candidate_id") REFERENCES "decisions"."pack_member"("workspace_id","pack_id","candidate_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "decisions"."pack_note" ADD CONSTRAINT "pack_note_pack_fk" FOREIGN KEY ("workspace_id","pack_id") REFERENCES "decisions"."pack"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE POLICY "member_facts_tenant_isolation" ON "decisions"."member_facts" AS PERMISSIVE FOR ALL TO public USING ("decisions"."member_facts"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("decisions"."member_facts"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "pack_note_tenant_isolation" ON "decisions"."pack_note" AS PERMISSIVE FOR ALL TO public USING ("decisions"."pack_note"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("decisions"."pack_note"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);