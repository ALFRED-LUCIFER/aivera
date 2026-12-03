-- Custom migration (drizzle-kit generate --custom): Drizzle emits ENABLE but not FORCE row-level security (ADR-005).
ALTER TABLE "interviews"."transcripts" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "interviews"."transcript_lines" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "interviews"."candidate_consents" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Consent answers are append-only (AIV-P1-200): a new answer is a new row. Deleting stays for the interview's cascade.
REVOKE UPDATE, TRUNCATE ON "interviews"."candidate_consents" FROM aivera_app;
