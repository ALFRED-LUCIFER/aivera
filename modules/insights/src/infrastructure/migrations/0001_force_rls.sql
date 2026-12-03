-- Custom migration (drizzle-kit generate --custom): Drizzle emits ENABLE but not FORCE row-level security (ADR-005).
ALTER TABLE "insights"."interview" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "insights"."hire" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "insights"."shortlist_decision" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "insights"."workspace_baseline" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "insights"."inbox" FORCE ROW LEVEL SECURITY;
