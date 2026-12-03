-- Custom migration (drizzle-kit generate --custom): Drizzle emits ENABLE but not FORCE row-level security (ADR-005).
ALTER TABLE "assistant"."turn" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "assistant"."proposal" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A turn is written once; the app deletes it only when it is past the 90-day retention (AIV-P2-028).
REVOKE UPDATE, TRUNCATE ON "assistant"."turn" FROM aivera_app;
--> statement-breakpoint
-- A proposal never changes what it proposes or for whom: the app may only mark it used (AIV-P2-030).
REVOKE UPDATE, TRUNCATE ON "assistant"."proposal" FROM aivera_app;
--> statement-breakpoint
GRANT UPDATE (used_at) ON "assistant"."proposal" TO aivera_app;
