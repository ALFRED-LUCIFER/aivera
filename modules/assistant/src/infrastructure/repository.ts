import type { Tx } from '@credalent/db/client';
import { and, eq, isNull, lt } from 'drizzle-orm';
import type { AssistantStore } from '../application/assistant.ts';
import { proposedActionSchema, type Proposal } from '../domain/proposal.ts';
import { proposal, turn } from './schema.ts';

/**
 * The assistant store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer;
 * row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 * shortcut: the 90-day retention runs when the workspace next asks, so a workspace that stops asking keeps its last
 * turns; add a worker sweep if one must be gone on the day.
 */
export function assistantStore(tx: Tx): AssistantStore {
  return {
    async saveTurn(t, before) {
      await tx.delete(turn).where(and(eq(turn.workspaceId, t.workspaceId), lt(turn.createdAt, before)));
      await tx.delete(proposal).where(and(eq(proposal.workspaceId, t.workspaceId), lt(proposal.createdAt, before)));
      await tx.insert(turn).values({
        id: t.id,
        workspaceId: t.workspaceId,
        userId: t.userId,
        page: t.page,
        question: t.question,
        answer: t.answer,
        createdAt: t.at,
      });
    },
    async insertProposals(rows) {
      await tx.insert(proposal).values(rows);
    },
    async claim(workspaceId, userId, proposalId, at): Promise<Proposal | null> {
      // One statement, so two confirms of one proposal cannot both claim it (single use).
      const [row] = await tx
        .update(proposal)
        .set({ usedAt: at })
        .where(
          and(
            eq(proposal.workspaceId, workspaceId),
            eq(proposal.userId, userId),
            eq(proposal.id, proposalId),
            isNull(proposal.usedAt),
          ),
        )
        .returning();
      if (!row) return null;
      // The stored action is parsed back, never trusted as written (AGENTS.md 3.7).
      return { ...row, action: proposedActionSchema.parse(row.action) };
    },
  };
}
