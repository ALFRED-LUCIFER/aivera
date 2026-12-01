import type { Tx } from '@credalent/db/client';
import { and, count, eq, gte, isNotNull } from 'drizzle-orm';
import type { QualityCounts } from '../contracts/index.ts';
import { aiFeedback, interviewOutcome } from './schema.ts';

/**
 * One workspace's AI quality signals since `since` (AIV-P1-127): verdicts by prompt version, deployment, verdict and
 * reason code, and counted interview outcomes. Counts only: no subject, actor, candidate or competency leaves here.
 * The `workspace_id` filter, then row-level security on the transaction's workspace (ADR-005).
 */
export async function qualityCounts(tx: Tx, workspaceId: string, since: Date): Promise<QualityCounts> {
  const feedback = await tx
    .select({
      templateVersion: aiFeedback.templateVersion,
      deployment: aiFeedback.deployment,
      verdict: aiFeedback.verdict,
      reasonCode: aiFeedback.reasonCode,
      count: count(),
    })
    .from(aiFeedback)
    .where(and(eq(aiFeedback.workspaceId, workspaceId), gte(aiFeedback.updatedAt, since)))
    .groupBy(aiFeedback.templateVersion, aiFeedback.deployment, aiFeedback.verdict, aiFeedback.reasonCode);
  const outcomes = await tx
    .select({ outcome: interviewOutcome.outcome, count: count() })
    .from(interviewOutcome)
    .where(
      and(
        eq(interviewOutcome.workspaceId, workspaceId),
        gte(interviewOutcome.createdAt, since),
        isNotNull(interviewOutcome.outcome),
      ),
    )
    .groupBy(interviewOutcome.outcome);
  return {
    feedback,
    outcomes: outcomes.flatMap((r) => (r.outcome ? [{ outcome: r.outcome, count: r.count }] : [])),
  };
}
