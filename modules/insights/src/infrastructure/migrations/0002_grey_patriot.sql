CREATE TABLE "insights"."pack" (
	"workspace_id" uuid NOT NULL,
	"pack_id" uuid NOT NULL,
	"job_id" uuid NOT NULL,
	"ready_at" timestamp with time zone NOT NULL,
	CONSTRAINT "pack_workspace_id_pack_id_pk" PRIMARY KEY("workspace_id","pack_id")
);
--> statement-breakpoint
ALTER TABLE "insights"."pack" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" DROP CONSTRAINT "workspace_baseline_metric_check";--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" DROP CONSTRAINT "workspace_baseline_value_check";--> statement-breakpoint
ALTER TABLE "insights"."interview" ADD COLUMN "application_id" uuid;--> statement-breakpoint
ALTER TABLE "insights"."interview" ADD COLUMN "by_hiring_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" ADD CONSTRAINT "workspace_baseline_metric_check" CHECK ("insights"."workspace_baseline"."metric" in ('interviews_per_completed_hire', 'shortlist_acceptance_rate', 'evidence_coverage', 'time_to_decision', 'candidates_interviewed_per_completed_hire', 'hiring_manager_hours_per_hire'));--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" ADD CONSTRAINT "workspace_baseline_value_check" CHECK ("insights"."workspace_baseline"."value" > 0);--> statement-breakpoint
CREATE POLICY "pack_tenant_isolation" ON "insights"."pack" AS PERMISSIVE FOR ALL TO public USING ("insights"."pack"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid) WITH CHECK ("insights"."pack"."workspace_id" = nullif(current_setting('app.workspace_id', true), '')::uuid);