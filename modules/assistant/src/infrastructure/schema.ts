import { tenantPolicy } from '@credalent/db/tenant-policy';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const assistant = pgSchema('assistant');

// user_id and the ids inside `action` are opaque ids of other modules' records: no foreign keys across modules
// (AGENTS.md 3.3). Both tables are kept 90 days (application/assistant.ts RETENTION_MS).

/** One question and its answer, per member (AIV-P2-028). The question and answer may name candidates: never logged. */
export const turn = assistant
  .table(
    'turn',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      userId: uuid('user_id').notNull(),
      page: text().notNull(),
      question: text().notNull(),
      answer: jsonb().notNull(),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      // QUESTION_MAX (domain/context.ts).
      check('turn_question_check', sql`btrim(${t.question}) <> '' and char_length(${t.question}) <= 500`),
      index('turn_workspace_created_idx').on(t.workspaceId, t.createdAt),
      tenantPolicy('turn_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

/**
 * A change the assistant proposed (AIV-P2-030): applied only by its member's confirm, once (`used_at`), before
 * `expires_at`. Proposing writes only here.
 */
export const proposal = assistant
  .table(
    'proposal',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      userId: uuid('user_id').notNull(),
      action: jsonb().notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
      usedAt: timestamp('used_at', { withTimezone: true }),
    },
    (t) => [
      check('proposal_expiry_check', sql`${t.expiresAt} > ${t.createdAt}`),
      index('proposal_workspace_created_idx').on(t.workspaceId, t.createdAt),
      tenantPolicy('proposal_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();
