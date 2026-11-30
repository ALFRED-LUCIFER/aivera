import type { Tx } from '@credalent/db/client';
import { and, asc, eq, inArray, isNotNull, isNull, max, notInArray, sql } from 'drizzle-orm';
import type { InterviewStore } from '../application/interviews.ts';
import { interview, roundPlans, scorecardDrafts } from './schema.ts';

/**
 * The interviews store over a workspace-scoped transaction. The `workspace_id` filter here is the first layer;
 * row-level security on the transaction's `app.workspace_id` is the second (ADR-005).
 */
export function interviewStore(tx: Tx): InterviewStore {
  return {
    async insert(values) {
      await tx.insert(interview).values(values);
    },
    async find(workspaceId, interviewId) {
      const [row] = await tx
        .select()
        .from(interview)
        .where(and(eq(interview.workspaceId, workspaceId), eq(interview.id, interviewId)));
      return row ?? null;
    },
    async moveStatus(workspaceId, interviewId, from, to) {
      const moved = await tx
        .update(interview)
        .set({ status: to })
        .where(and(eq(interview.workspaceId, workspaceId), eq(interview.id, interviewId), eq(interview.status, from)))
        .returning({ id: interview.id });
      return moved.length === 1;
    },
    async schedule(workspaceId, interviewId, from, scheduledAt, interviewerUserId) {
      const moved = await tx
        .update(interview)
        .set({ status: 'scheduled', scheduledAt, interviewerUserId })
        .where(and(eq(interview.workspaceId, workspaceId), eq(interview.id, interviewId), eq(interview.status, from)))
        .returning({ id: interview.id });
      return moved.length === 1;
    },
    async setMeetingUrl(workspaceId, interviewId, from, url) {
      const set = await tx
        .update(interview)
        .set({ meetingUrl: url })
        .where(and(eq(interview.workspaceId, workspaceId), eq(interview.id, interviewId), eq(interview.status, from)))
        .returning({ id: interview.id });
      return set.length === 1;
    },
    list(workspaceId, statuses, interviewerUserId) {
      return tx
        .select()
        .from(interview)
        .where(
          and(
            eq(interview.workspaceId, workspaceId),
            inArray(interview.status, [...statuses]),
            interviewerUserId ? eq(interview.interviewerUserId, interviewerUserId) : undefined,
          ),
        )
        .orderBy(sql`${interview.scheduledAt} asc nulls last`, asc(interview.createdAt), asc(interview.id));
    },
    async findDraft(workspaceId, interviewId) {
      const [row] = await tx
        .select({ competencies: scorecardDrafts.competencies, recommendation: scorecardDrafts.recommendation })
        .from(scorecardDrafts)
        .where(and(eq(scorecardDrafts.workspaceId, workspaceId), eq(scorecardDrafts.interviewId, interviewId)));
      return row ?? null;
    },
    async saveDraft(row) {
      const { interviewId: _id, workspaceId: _workspace, ...values } = row;
      await tx
        .insert(scorecardDrafts)
        .values(row)
        .onConflictDoUpdate({
          target: scorecardDrafts.interviewId,
          set: values,
          setWhere: eq(scorecardDrafts.workspaceId, row.workspaceId),
        });
    },
    async findPlan(workspaceId, jobId) {
      const [row] = await tx
        .select({ rounds: roundPlans.rounds })
        .from(roundPlans)
        .where(
          and(eq(roundPlans.workspaceId, workspaceId), jobId ? eq(roundPlans.jobId, jobId) : isNull(roundPlans.jobId)),
        );
      return row?.rounds ?? null;
    },
    async savePlan(row) {
      await tx
        .insert(roundPlans)
        .values(row)
        .onConflictDoUpdate({
          target: [roundPlans.workspaceId, roundPlans.jobId],
          set: { rounds: row.rounds, updatedBy: row.updatedBy, updatedAt: row.updatedAt },
        });
    },
    forApplication(workspaceId, applicationId) {
      return tx
        .select()
        .from(interview)
        .where(and(eq(interview.workspaceId, workspaceId), eq(interview.applicationId, applicationId)));
    },
    async highestRound(workspaceId, jobId) {
      // With no job: the interviews of every job that has no plan of its own, which run on the default.
      const ownPlans = tx
        .select({ jobId: roundPlans.jobId })
        .from(roundPlans)
        .where(and(eq(roundPlans.workspaceId, workspaceId), isNotNull(roundPlans.jobId)));
      const [row] = await tx
        .select({ round: max(interview.round) })
        .from(interview)
        .where(
          and(
            eq(interview.workspaceId, workspaceId),
            jobId ? eq(interview.jobId, jobId) : notInArray(interview.jobId, ownPlans),
          ),
        );
      return row?.round ?? 0;
    },
    async deleteAll(workspaceId) {
      await tx.delete(interview).where(eq(interview.workspaceId, workspaceId));
      await tx.delete(roundPlans).where(eq(roundPlans.workspaceId, workspaceId));
    },
  };
}
