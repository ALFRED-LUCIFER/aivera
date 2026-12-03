-- Custom migration (drizzle-kit generate --custom), AIV-P2-026: Drizzle emits ENABLE but not FORCE row-level security
-- (ADR-005).
ALTER TABLE "insights"."pack" FORCE ROW LEVEL SECURITY;
