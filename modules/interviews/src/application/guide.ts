import type { Tx } from '@credalent/db';
import type { WorkspaceContext } from '@credalent/workspaces';
import { guideDraftSchema, guideNote, type GuideDraft, type GuideGap, type GuideStatus } from '../domain/guide.ts';
import type { InterviewStore, Ports } from './interviews.ts';

/** A stored guide, as the scorecard and the profile read it. */
export type StoredGuide = { status: GuideStatus; gaps: GuideGap[]; createdAt: Date };

export type GuideStore = {
  find(workspaceId: string, interviewId: string): Promise<StoredGuide | null>;
  /** Stores the interview's guide; false when it already has one, so a redelivered message stores nothing. */
  insert(
    row: StoredGuide & { workspaceId: string; interviewId: string; promptVersion: string | null },
  ): Promise<boolean>;
  /** The guide status of each of the interviews that has one. */
  statuses(
    workspaceId: string,
    interviewIds: readonly string[],
  ): Promise<{ interviewId: string; status: GuideStatus }[]>;
  /** The probes of the newest ready guide among the candidate's interviews on the job. */
  probes(workspaceId: string, candidateId: string, jobId: string): Promise<{ competencyId: string; text: string }[]>;
};

export type GuidePorts = {
  storeFor(tx: Tx): Pick<InterviewStore, 'find'>;
  guidesFor(tx: Tx): GuideStore;
  /** The assessment's guide draft for the interview's competencies (`createGuideDrafter`), as the system. */
  draftGuide(
    tx: Tx,
    workspaceId: string,
    input: { candidateId: string; jobId: string; competencyIds: readonly string[] },
  ): Promise<unknown>;
  /** Audits a stored guide as the system, the last statement of the job (AGENTS.md 3.6). */
  auditGuide(
    tx: Tx,
    workspaceId: string,
    entry: { interviewId: string; round: number; gaps: number; note: string },
  ): Promise<void>;
  now(): Date;
};

/**
 * The worker's job `interviews.guide.generate` (AIV-P2-003), after `InterviewScheduled.v1`: asks the assessment for
 * the guide of the interview's competencies and stores it once (`ready`, `no_gaps`, or `failed`: "Guide could not be
 * generated", and the interviewer writes questions by hand). A ready guide is audited "Round 1 guide generated from 2
 * evidence gaps." It contacts nobody and changes no score, stage or status. An interview gone (the seed's reset),
 * ended, or already holding a guide is left alone.
 */
// shortcut: a spent daily AI budget stores a failed guide rather than waiting for the next day, as the meeting summary
// does; reschedule it (SUMMARY_QUEUE's retryAt) if pilot workspaces hit their budget.
export async function generateGuide(
  ports: GuidePorts,
  tx: Tx,
  workspaceId: string,
  interviewId: string,
): Promise<void> {
  const interview = await ports.storeFor(tx).find(workspaceId, interviewId);
  if (!interview || interview.status === 'completed' || interview.status === 'cancelled') return;
  const guides = ports.guidesFor(tx);
  if (await guides.find(workspaceId, interviewId)) return;
  const { candidateId, jobId, competencyIds, round } = interview;
  // Validated at this module's boundary (AGENTS.md 3.7): a draft off its shape is stored as failed, never patched.
  const parsed = guideDraftSchema.safeParse(
    await ports.draftGuide(tx, workspaceId, { candidateId, jobId, competencyIds }),
  );
  const draft: GuideDraft = parsed.success ? parsed.data : { status: 'failed', reason: 'draft_shape' };
  const gaps = draft.status === 'ready' ? draft.gaps : [];
  const stored = await guides.insert({
    workspaceId,
    interviewId,
    status: draft.status,
    gaps,
    promptVersion: draft.status === 'ready' ? draft.promptVersion : null,
    createdAt: ports.now(),
  });
  if (stored && draft.status === 'ready')
    await ports.auditGuide(tx, workspaceId, {
      interviewId,
      round,
      gaps: gaps.length,
      note: guideNote(round, gaps.length),
    });
}

type Visible = (ctx: WorkspaceContext, interviewId: string) => Promise<unknown>;

/** The guide reads; `getInterview` decides who may see an interview, so these see exactly what it shows. */
export function guideUseCases(
  ports: Pick<GuidePorts, 'guidesFor'> & Pick<Ports, 'authorize' | 'jobResource'>,
  reads: { getInterview: Visible; listInterviews(ctx: WorkspaceContext, filter: 'ongoing'): Promise<{ id: string }[]> },
) {
  return {
    /** The interview's guide, or null when there is none yet or the context cannot see the interview. */
    async getGuide(ctx: WorkspaceContext, interviewId: string): Promise<StoredGuide | null> {
      if (!(await reads.getInterview(ctx, interviewId))) return null;
      return ports.guidesFor(ctx.tx).find(ctx.workspaceId, interviewId);
    },
    /** The guide status of each ongoing interview the context sees that has a guide (the Interviews list's "Guide ready"). */
    async guideStatuses(ctx: WorkspaceContext): Promise<Map<string, GuideStatus>> {
      const ids = (await reads.listInterviews(ctx, 'ongoing')).map((i) => i.id);
      const rows = ids.length ? await ports.guidesFor(ctx.tx).statuses(ctx.workspaceId, ids) : [];
      return new Map(rows.map((r) => [r.interviewId, r.status]));
    },
    /**
     * The "Walk through ..." probes of the candidate's newest ready guide on the job (the profile's "Needs live
     * verification"), for whoever may see the candidate on the job (`candidate.view`, as the profile).
     */
    async guideProbes(ctx: WorkspaceContext, candidateId: string, jobId: string) {
      const job = await ports.jobResource(ctx, jobId);
      if (!job) return [];
      await ports.authorize(ctx, 'candidate.view', job);
      return ports.guidesFor(ctx.tx).probes(ctx.workspaceId, candidateId, jobId);
    },
  };
}
