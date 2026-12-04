CREATE SCHEMA "insights";
--> statement-breakpoint
CREATE TABLE "insights"."hire" (
	"workspace_id" uuid NOT NULL,
	"application_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"completed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "hire_workspace_id_application_id_pk" PRIMARY KEY("workspace_id","application_id")
);
--> statement-breakpoint
ALTER TABLE "insights"."hire" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "insights"."inbox" (
	"consumer" text NOT NULL,
	"message_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"handled_at" timestamp with time zone NOT NULL,
	CONSTRAINT "inbox_consumer_message_id_pk" PRIMARY KEY("consumer","message_id")
);
--> statement-breakpoint
ALTER TABLE "insights"."inbox" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "insights"."interview" (
	"workspace_id" uuid NOT NULL,
	"interview_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "interview_workspace_id_interview_id_pk" PRIMARY KEY("workspace_id","interview_id")
);
--> statement-breakpoint
ALTER TABLE "insights"."interview" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "insights"."shortlist_decision" (
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"candidate_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"accepted" boolean NOT NULL,
	"decided_at" timestamp with time zone NOT NULL,
	CONSTRAINT "shortlist_decision_workspace_id_pack_id_candidate_id_pk" PRIMARY KEY("workspace_id","pack_id","candidate_id")
);
--> statement-breakpoint
ALTER TABLE "insights"."shortlist_decision" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "insights"."workspace_baseline" (
	"workspace_id" uuid NOT NULL,
	"metric" text NOT NULL,
	"value" double precision NOT NULL,
	"source" text NOT NULL,
	"entered_by" uuid NOT NULL,
	"entered_at" timestamp with time zone NOT NULL,
	CONSTRAINT "workspace_baseline_workspace_id_metric_pk" PRIMARY KEY("workspace_id","metric"),
	CONSTRAINT "workspace_baseline_metric_check" CHECK ("insights"."workspace_baseline"."metric" in ('interviews_per_completed_hire', 'shortlist_acceptance_rate')),
	CONSTRAINT "workspace_baseline_value_check" CHECK ("insights"."workspace_baseline"."value" >= 0),
	CONSTRAINT "workspace_baseline_source_check" CHECK (btrim("insights"."workspace_baseline"."source") <> '' and char_length("insights"."workspace_baseline"."source") <= 200)
);
--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE POLICY "hire_tenant_isolation" ON "insights"."hire" AS PERMISSIVE FOR ALL TO public USING ("insights"."hire"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."hire"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "inbox_tenant_isolation" ON "insights"."inbox" AS PERMISSIVE FOR ALL TO public USING ("insights"."inbox"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."inbox"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "interview_tenant_isolation" ON "insights"."interview" AS PERMISSIVE FOR ALL TO public USING ("insights"."interview"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."interview"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "shortlist_decision_tenant_isolation" ON "insights"."shortlist_decision" AS PERMISSIVE FOR ALL TO public USING ("insights"."shortlist_decision"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."shortlist_decision"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);--> statement-breakpoint
CREATE POLICY "workspace_baseline_tenant_isolation" ON "insights"."workspace_baseline" AS PERMISSIVE FOR ALL TO public USING ("insights"."workspace_baseline"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."workspace_baseline"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);