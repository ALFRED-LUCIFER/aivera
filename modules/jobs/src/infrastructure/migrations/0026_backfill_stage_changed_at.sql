-- Custom migration (drizzle-kit generate --custom), AIV-P2-018: a job made before 0025 has no recorded stage change. Falling
-- back to created_at would count every day since creation as days in stage and flag it "At risk: evidence slow" falsely,
-- so its stage counts from this migration instead.
-- shortcut: days in stage for these jobs undercount by the time before this migration; it corrects itself on their next stage change.
UPDATE "jobs"."job" SET "stage_changed_at" = now() WHERE "stage_changed_at" IS NULL;
