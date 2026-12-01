// A recruiter's or hiring owner's verdict on one AI output (AIV-P1-126). It writes one feedback row and its audit entry
// and nothing else: no score, rank, stage, explanation or question changes, and nothing that scores reads it
// (architecture rule `feedback-not-ranking`). Not in telemetry: the database and the audit log only.
import { deploymentOf, EXPLAIN_RANKING_VERSION } from '@credalent/ai';
import type { Tx } from '@credalent/db';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import {
  feedbackInput,
  type FeedbackInput,
  type ReasonCode,
  type SubjectKind,
  type Verdict,
} from '../domain/feedback.ts';
import type { SuggestedGap } from '../domain/questions.ts';
import type { Ports } from './assessment.ts';
import type { ExplainPorts } from './explain.ts';

export type FeedbackRow = {
  id: string;
  workspaceId: string;
  jobId: string;
  subjectKind: SubjectKind;
  subjectId: string;
  templateVersion: string | null;
  deployment: string | null;
  verdict: Verdict;
  reasonCode: ReasonCode | null;
  actorId: string;
  createdAt: Date;
};

export type FeedbackStore = {
  /** A snapshot's stored suggested questions with their prompt version, or null. */
  questions(workspaceId: string, resultId: string): Promise<{ promptVersion: string; gaps: SuggestedGap[] } | null>;
  /** Inserts the person's verdict on the subject, or replaces their earlier one; the row's id either way. */
  upsert(row: FeedbackRow): Promise<string>;
};

/** What a subject is about: its candidate and job, and the prompt and deployment behind it (null: no model wrote it). */
type Subject = { candidateId: string; jobId: string; templateVersion: string | null; deployment: string | null };

export type FeedbackPorts = Pick<Ports, 'storeFor' | 'authorize' | 'candidateJob' | 'newId' | 'now'> &
  Pick<ExplainPorts, 'explanationsFor'> & {
    feedbackFor(tx: Tx): FeedbackStore;
    /** A meeting summary's proposal for a competency (the interviews module); null: the workspace has none. */
    proposalOf?(
      ctx: WorkspaceContext,
      summaryId: string,
      competencyId: string,
    ): Promise<{ candidateId: string; jobId: string; promptVersion: string | null } | null>;
    /** Writes `ai_feedback.recorded` in `ctx.tx`: the last statement before commit (AGENTS.md 3.6). */
    auditFeedback(
      ctx: WorkspaceContext,
      feedbackId: string,
      after: Pick<FeedbackRow, 'subjectKind' | 'subjectId' | 'jobId' | 'verdict' | 'reasonCode'>,
    ): Promise<void>;
  };

export function feedbackUseCases(ports: FeedbackPorts) {
  const { storeFor, authorize, candidateJob, explanationsFor, feedbackFor, proposalOf, auditFeedback } = ports;

  // shortcut: the deployment recorded is the task's current one, not stored with the output; store it with the output
  // if a task ever moves deployment.
  const subjectOf = async (ctx: WorkspaceContext, kind: SubjectKind, id: string): Promise<Subject | null> => {
    if (kind === 'proposed_change') {
      const [summaryId = '', competencyId = ''] = id.split(':');
      const proposal = await proposalOf?.(ctx, summaryId, competencyId);
      return proposal
        ? { ...proposal, templateVersion: proposal.promptVersion, deployment: deploymentOf('interviews.mapSummary') }
        : null;
    }
    const [resultId = '', competencyId, index] = id.split(':');
    const snapshot = await storeFor(ctx.tx).byId(ctx.workspaceId, resultId);
    if (!snapshot) return null;
    const about = { candidateId: snapshot.candidateId, jobId: snapshot.jobId };
    if (kind === 'ranking') return { ...about, templateVersion: null, deployment: null };
    if (kind === 'explanation') {
      // The model's explanation is cached; without one the page showed the template (AIV-P1-033).
      const ai = await explanationsFor(ctx.tx).get(ctx.workspaceId, resultId, EXPLAIN_RANKING_VERSION);
      return ai
        ? { ...about, templateVersion: EXPLAIN_RANKING_VERSION, deployment: deploymentOf('assessment.explainRanking') }
        : { ...about, templateVersion: 'template', deployment: null };
    }
    const stored = await feedbackFor(ctx.tx).questions(ctx.workspaceId, resultId);
    const question = stored?.gaps.find((g) => g.competencyId === competencyId)?.questions[Number(index)];
    return stored && question
      ? { ...about, templateVersion: stored.promptVersion, deployment: deploymentOf('assessment.suggestQuestions') }
      : null;
  };

  return {
    /**
     * Records the member's verdict on one AI output, replacing their earlier one on the same subject, and audits it
     * (`ai_feedback.recorded`) as the last statement. `ai_feedback.record` on the subject's job: admins and recruiters,
     * hiring owners granted the job; `ForbiddenError`, recording nothing, for anyone else and for a subject the
     * workspace does not have. A zod error, before anything is read, for a malformed input (a reason missing with
     * "not helpful" or "corrected", or given with "helpful"). Changes nothing else.
     */
    async recordAiFeedback(ctx: WorkspaceContext, raw: FeedbackInput): Promise<{ feedbackId: string }> {
      const input = feedbackInput.parse(raw);
      const subject = await subjectOf(ctx, input.subjectKind, input.subjectId);
      if (!subject) throw new ForbiddenError();
      await authorize(
        ctx,
        'ai_feedback.record',
        (await candidateJob(ctx, subject.candidateId, subject.jobId)) ?? undefined,
      );
      const feedbackId = await feedbackFor(ctx.tx).upsert({
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        jobId: subject.jobId,
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
        templateVersion: subject.templateVersion,
        deployment: subject.deployment,
        verdict: input.verdict,
        reasonCode: input.reasonCode,
        actorId: ctx.userId,
        createdAt: ports.now(),
      });
      await auditFeedback(ctx, feedbackId, {
        subjectKind: input.subjectKind,
        subjectId: input.subjectId,
        jobId: subject.jobId,
        verdict: input.verdict,
        reasonCode: input.reasonCode,
      });
      return { feedbackId };
    },
  };
}
