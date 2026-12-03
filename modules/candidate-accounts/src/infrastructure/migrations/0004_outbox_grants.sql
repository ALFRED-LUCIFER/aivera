-- Custom migration (drizzle-kit generate --custom), the grants accountOutboxTable documents (packages/db/src/outbox.ts):
-- FORCE row-level security (ADR-005, ADR-009); the app only writes and reads its own account's events; the relay reads
-- every event and may change only the delivery columns, with no grant on any other table (AIV-P0-014).
ALTER TABLE "candidate_accounts"."outbox" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON "candidate_accounts"."outbox" FROM aivera_app;
--> statement-breakpoint
GRANT USAGE ON SCHEMA "candidate_accounts" TO aivera_relay;
--> statement-breakpoint
-- Not candidate_account_id: the relay never needs the account behind an event (ADR-009).
GRANT SELECT (id, workspace_id, type, payload, correlation_id, dedupe_key, occurred_at, attempts, next_attempt_at, sent_at),
  UPDATE (attempts, next_attempt_at, sent_at) ON "candidate_accounts"."outbox" TO aivera_relay;
