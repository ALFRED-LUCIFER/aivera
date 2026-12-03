import type { Tx } from '@credalent/db/client';
import { and, count, countDistinct, eq, inArray, isNotNull, notInArray, sql } from 'drizzle-orm';
import type { InsightsStore } from '../application/metrics.ts';
import type { HireCounts, ShortlistCounts } from '../domain/metrics.ts';
import { hire, interview, shortlistDecision, workspaceBaseline } from './schema.ts';

/**
 * The read models over a workspace-scoped transaction. The `workspace_id` filter here is the first layer; row-level
 * security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function insightsStore(tx: Tx): InsightsStore {
  async function hireCounts(workspaceId: string): Promise<HireCounts> {
    const inWorkspace = eq(interview.workspaceId, workspaceId);
    const hiredJobs = tx.select({ jobId: hire.jobId }).from(hire).where(eq(hire.workspaceId, workspaceId));
    const [[hires], [held], [underWay]] = await Promise.all([
      tx.select({ n: count() }).from(hire).where(eq(hire.workspaceId, workspaceId)),
      tx
        .select({ n: count() })
        .from(interview)
        .where(and(inWorkspace, isNotNull(interview.completedAt), inArray(interview.jobId, hiredJobs))),
      tx
        .select({ jobs: countDistinct(interview.jobId), n: count() })
        .from(interview)
        .where(and(inWorkspace, notInArray(interview.jobId, hiredJobs))),
    ]);
    return {
      hires: hires?.n ?? 0,
      interviewsOnHiredJobs: held?.n ?? 0,
      jobsUnderWay: underWay?.jobs ?? 0,
      interviewsOnJobsUnderWay: underWay?.n ?? 0,
    };
  }

  async function shortlistCounts(workspaceId: string): Promise<ShortlistCounts> {
    const [row] = await tx
      .select({ decided: count(), accepted: sql<number>`count(*) filter (where ${shortlistDecision.accepted})::int` })
      .from(shortlistDecision)
      .where(eq(shortlistDecision.workspaceId, workspaceId));
    return { decided: row?.decided ?? 0, accepted: row?.accepted ?? 0 };
  }

  return {
    hireCounts,
    shortlistCounts,
    async baseline(workspaceId, key) {
      const [row] = await tx
        .select({ value: workspaceBaseline.value, source: workspaceBaseline.source })
        .from(workspaceBaseline)
        .where(and(eq(workspaceBaseline.workspaceId, workspaceId), eq(workspaceBaseline.metric, key)));
      return row ?? null;
    },
  };
}

/** The consumers' writes, in the envelope's workspace transaction; each is idempotent on its key. */
export function readModelWriter(tx: Tx) {
  return {
    async interviewScheduled(workspaceId: string, interviewId: string, jobId: string) {
      await tx.insert(interview).values({ workspaceId, interviewId, jobId }).onConflictDoNothing();
    },
    async interviewCompleted(workspaceId: string, interviewId: string, jobId: string, at: Date) {
      // The first completion wins: a redelivery or a late `InterviewScheduled.v1` never moves it.
      await tx
        .insert(interview)
        .values({ workspaceId, interviewId, jobId, completedAt: at })
        .onConflictDoUpdate({
          target: [interview.workspaceId, interview.interviewId],
          set: { completedAt: sql`coalesce(${interview.completedAt}, excluded.completed_at)` },
        });
    },
    async shortlistDecided(rows: (typeof shortlistDecision.$inferInsert)[]) {
      if (rows.length > 0) await tx.insert(shortlistDecision).values(rows).onConflictDoNothing();
    },
  };
}
