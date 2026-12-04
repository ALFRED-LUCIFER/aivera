-- Custom migration (drizzle-kit generate --custom), AIV-P2-018: a job made before 0025 has no recorded stage change. Falling
-- back to created_at would count every day since creation as days in stage and flag it "At risk: evidence slow" falsely,
-- so its stage counts from this migration instead. A type rewrite fills every row: an UPDATE run by the migrator under
-- FORCE ROW LEVEL SECURITY matches none, and 0027's SET NOT NULL then fails (deploy-dev, 3 Dec 2026).
-- shortcut: days in stage for these jobs undercount by the time before this migration; it corrects itself on their next stage change.
ALTER TABLE "jobs"."job" ALTER COLUMN "stage_changed_at" SET DATA TYPE timestamp with time zone USING coalesce("stage_changed_at", now());
