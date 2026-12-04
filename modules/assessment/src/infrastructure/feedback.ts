import type { Tx } from '@credalent/db/client';
import { and, eq, sql } from 'drizzle-orm';
import type { FeedbackStore } from '../application/feedback.ts';
import { aiFeedback, suggestedQuestions } from './schema.ts';

/** The AI feedback store over a workspace-scoped transaction: the `workspace_id` filter, then row-level security (ADR-005). */
export function feedbackStore(tx: Tx): FeedbackStore {
  return {
    async questions(workspaceId, resultId) {
      const [row] = await tx
        .select({ promptVersion: suggestedQuestions.promptVersion, gaps: suggestedQuestions.gaps })
        .from(suggestedQuestions)
        .where(and(eq(suggestedQuestions.workspaceId, workspaceId), eq(suggestedQuestions.resultId, resultId)));
      return row ?? null;
    },
    async upsert(row) {
      // One row per person and subject: a second verdict replaces the first and keeps the row's id and created_at.
      const [saved] = await tx
        .insert(aiFeedback)
        .values({ ...row, updatedAt: row.createdAt })
        .onConflictDoUpdate({
          target: [aiFeedback.workspaceId, aiFeedback.subjectKind, aiFeedback.subjectId, aiFeedback.actorId],
          set: {
            verdict: sql`excluded.verdict`,
            reasonCode: sql`excluded.reason_code`,
            templateVersion: sql`excluded.template_version`,
            deployment: sql`excluded.deployment`,
            updatedAt: sql`excluded.updated_at`,
          },
        })
        .returning({ id: aiFeedback.id });
      if (!saved) throw new Error('AI feedback was not stored');
      return saved.id;
    },
  };
}
