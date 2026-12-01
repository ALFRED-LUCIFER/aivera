-- Custom migration (drizzle-kit generate --custom): Drizzle emits ENABLE but not FORCE row-level security (ADR-005).
-- A first pass is written once per result: the app may add rows and delete them with their result (erasure), never rewrite one.
ALTER TABLE "assessment"."first_pass" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON "assessment"."first_pass" FROM aivera_app;
