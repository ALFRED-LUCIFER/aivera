// Builds the interviews module for an app (ADR-002: only apps and test suites import this).
import {
  AiUnavailable,
  BudgetExceeded,
  ContentFiltered,
  detectUnusualContent,
  findingsWithoutHearsay,
  InvalidCitation,
  mapSummaryRequest,
  MissingIdentifiers,
  SchemaMismatch,
  SourceTooLong,
  UncitedOutput,
  type AiClient,
} from '@credalent/ai';
import type { AuditContract } from '@credalent/audit';
import type { Db, Tx } from '@credalent/db';
import type { Handler, Scheduler } from '@credalent/db/consumer';
import { enqueue, newEnvelope } from '@credalent/db/outbox';
import { withWorkspace } from '@credalent/db/with-workspace';
import { uuidv7 } from '@credalent/db/uuidv7';
import type { ApprovedRubricReads, JobsContract } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { grantsCover, JOB_SCOPED_ROLES, type WorkspacesContract } from '@credalent/workspaces';
import { generateGuide, guideUseCases, type GuidePorts } from './application/guide.ts';
import { interviewUseCases, type Ports } from './application/interviews.ts';
import {
  analyseSummary,
  summaryUseCases,
  type AnalysisPorts,
  type DecisionPorts,
  type SummaryPorts,
} from './application/summary.ts';
import { submitUseCases, type SubmitPorts } from './application/submit.ts';
import { purgeTranscripts, transcriptUseCases } from './application/transcripts.ts';
import {
  InterviewCompletedV1,
  InterviewScheduledV1,
  MeetingSummarySubmittedV1,
  type InterviewsContract,
} from './contracts/index.ts';
import { guideStore } from './infrastructure/guideRepository.ts';
import { interviewStore } from './infrastructure/repository.ts';
import { inbox, outbox } from './infrastructure/schema.ts';
import { summaryStore } from './infrastructure/summaryRepository.ts';
import { transcriptStore } from './infrastructure/transcriptRepository.ts';

// shortcut: the summary analysis shares the `assessment` queue, which every environment already has and consumes, so
// the pilot needs no infrastructure change; give interviews its own queue (infra/modules/messaging.bicep) with the
// first consumer of InterviewCompleted.v1 (AIV-P2-006).
export const SUMMARY_QUEUE = 'assessment';

const unusualSpans: SummaryPorts['unusualSpans'] = (text) => detectUnusualContent(text);

const notWired = async (): Promise<never> => {
  throw new Error('Meeting summaries, the score preview and the scorecard submit are not wired in this app');
};

/**
 * `approvedRubric` is the jobs composition's `createApprovedRubricReads().approvedRubric`; `findApplication` is the intake
 * composition's `findApplication`. Both are unauthorised reads this module calls only for the job it then authorises.
 * Taken as functions, not modules, so intake can call this contract (AIV-P1-114) without a package cycle.
 * `now` is the injected clock (AGENTS.md 3.9); tests pass a fixed one. `decisions` are the assessment's and the
 * evidence contract's commands a meeting summary (AIV-P1-115) and a submitted scorecard (AIV-P2-006) end in, as
 * functions for the same reason; without them those commands throw. The submit also needs `suggestedQuestions`, the
 * questions its page shows; planning a round whose plan names no competencies needs `interviewGaps` (AIV-P2-095);
 * setting a meeting link needs `auditMeetingLink` (AIV-P1-197).
 */
export function createInterviews(
  workspaces: Pick<WorkspacesContract, 'authorize' | 'getWorkspace' | 'listMembers' | 'listJobGrants'>,
  jobs: Pick<JobsContract, 'getJob'>,
  approvedRubric: ApprovedRubricReads['approvedRubric'],
  findApplication: Ports['findApplication'],
  now: () => Date = () => new Date(),
  decisions?: DecisionPorts &
    Partial<Pick<SubmitPorts, 'suggestedQuestions'> & Pick<Ports, 'interviewGaps' | 'auditMeetingLink' | 'auditPanel'>>,
): InterviewsContract {
  const ports: Ports = {
    storeFor: interviewStore,
    publishInterviewScheduled: (tx, interview) =>
      enqueue(tx, outbox, InterviewScheduledV1, {
        workspaceId: interview.workspaceId,
        payload: { interviewId: interview.id, applicationId: interview.applicationId },
        dedupeKey: `interview-scheduled:${interview.id}`,
        occurredAt: now(),
      }),
    authorize: (ctx, action, resource) => workspaces.authorize(ctx, action, resource),
    jobResource: async (ctx, jobId) => {
      const job = await jobs.getJob(ctx, jobId);
      return job && { jobId: job.id, clientId: job.clientId };
    },
    findApplication,
    approvedRubric,
    async canInterview(ctx, userId, job) {
      const member = (await workspaces.listMembers(ctx)).find((m) => m.userId === userId);
      if (member?.status !== 'active') return false;
      if (!JOB_SCOPED_ROLES.includes(member.role)) return true;
      // Read only by admins and recruiters (job_access.view), the roles createInterview has already authorised.
      const grants = (await workspaces.listJobGrants(ctx)).filter((g) => g.userId === userId);
      return grantsCover(grants, job);
    },
    isSyntheticWorkspace: async (ctx) => (await workspaces.getWorkspace(ctx))?.synthetic === true,
    ...(decisions?.interviewGaps && { interviewGaps: decisions.interviewGaps }),
    ...(decisions?.auditMeetingLink && { auditMeetingLink: decisions.auditMeetingLink }),
    ...(decisions?.auditPanel && { auditPanel: decisions.auditPanel }),
    newId: () => uuidv7(),
    now,
  };
  const interviewReads = interviewUseCases(ports);
  return {
    ...interviewReads,
    ...transcriptUseCases({ ...ports, transcriptsFor: transcriptStore }),
    ...guideUseCases({ ...ports, guidesFor: guideStore }, interviewReads),
    ...(decisions?.suggestedQuestions
      ? submitUseCases({
          ...ports,
          ...decisions,
          suggestedQuestions: decisions.suggestedQuestions,
          rubric: approvedRubric,
          publishInterviewCompleted: (tx, interview) =>
            enqueue(tx, outbox, InterviewCompletedV1, {
              workspaceId: interview.workspaceId,
              payload: { interviewId: interview.id, applicationId: interview.applicationId },
              dedupeKey: `interview-completed:${interview.id}`,
              occurredAt: now(),
            }),
        })
      : { submitScorecard: notWired }),
    ...(decisions
      ? summaryUseCases({
          ...ports,
          ...decisions,
          summariesFor: summaryStore,
          transcriptsFor: transcriptStore,
          rubric: approvedRubric,
          unusualSpans,
          publishSubmitted: (tx, summary) =>
            enqueue(tx, outbox, MeetingSummarySubmittedV1, {
              workspaceId: summary.workspaceId,
              payload: { summaryId: summary.id, interviewId: summary.interviewId },
              dedupeKey: `meeting-summary:${summary.id}`,
              occurredAt: summary.createdAt,
            }),
        })
      : {
          previewScorecardRatings: notWired,
          submitMeetingSummary: notWired,
          submitTranscriptSummary: notWired,
          getMeetingSummary: notWired,
          fillScorecardFromSummary: notWired,
          declineSummaryProposals: notWired,
          proposalSubject: notWired,
        }),
  };
}

/**
 * The worker's job `interviews.guide.generate` (AIV-P2-003), on `SUMMARY_QUEUE`: after `InterviewScheduled.v1` it asks
 * the assessment's guide drafter (`createGuideDrafter` in `@credalent/assessment/composition`, wired by the worker) for
 * the interview's guide and stores it once, in the envelope's workspace transaction, once per message id
 * (`interviews.inbox`). `audit` records a ready guide as the system.
 */
export function createGuideHandlers(config: {
  draftGuide: GuidePorts['draftGuide'];
  audit: Pick<AuditContract, 'record'>;
  now?: () => Date;
}): Handler<unknown>[] {
  const ports: GuidePorts = {
    storeFor: interviewStore,
    guidesFor: guideStore,
    draftGuide: config.draftGuide,
    now: config.now ?? (() => new Date()),
    auditGuide: (tx, workspaceId, { interviewId, round, gaps, note }) =>
      config.audit.record(
        { tx, workspaceId, actor: { type: 'system' } },
        {
          action: 'interview.guide_generated',
          subject: { type: 'interview', id: interviewId },
          note,
          after: { round, gaps },
        },
      ),
  };
  return [
    {
      event: InterviewScheduledV1,
      inbox,
      consumer: 'interviews.guide.generate',
      handle: (tx, { interviewId }, envelope) => generateGuide(ports, tx, envelope.workspaceId, interviewId),
    } satisfies Handler<{ interviewId: string; applicationId: string }>,
  ];
}

// The answers a redelivery cannot change, and a model that stayed unavailable through the client's own retries: the
// summary is marked "could not be analysed" and the person rates on the scorecard, or pastes it again.
const REJECTED = [SchemaMismatch, InvalidCitation, UncitedOutput, AiUnavailable, MissingIdentifiers, SourceTooLong];

/**
 * The worker's job `interviews.summary.analyse` (AIV-P1-115), on `SUMMARY_QUEUE`: after `MeetingSummarySubmitted.v1`
 * it asks `interviews.mapSummary` through `ai` and stores one proposal per competency the interview tests, in the
 * envelope's workspace transaction, once per message id (`interviews.inbox`). It proposes only. `ai` undefined (no
 * model configured) marks the summary "could not be analysed". A spent daily AI budget marks it waiting and schedules
 * the same message for 00:05 UTC the next day (AIV-P1-089).
 */
export function createSummaryHandlers(config: {
  ai: Pick<AiClient, 'generateStructured'> | undefined;
  approvedRubric: ApprovedRubricReads['approvedRubric'];
  identifiersOf: AnalysisPorts['identifiersOf'];
  memberName: AnalysisPorts['memberName'];
  scheduler: Scheduler;
  now?: () => Date;
}): Handler<unknown>[] {
  const now = config.now ?? (() => new Date());
  const ports: AnalysisPorts = {
    storeFor: interviewStore,
    summariesFor: summaryStore,
    transcriptsFor: transcriptStore,
    rubric: config.approvedRubric,
    unusualSpans,
    identifiersOf: config.identifiersOf,
    memberName: config.memberName,
    now,
    async mapSummary({ workspaceId, summaryId, competencies, text, transcript, identifiers }) {
      if (!config.ai) return 'failed';
      const request = mapSummaryRequest(competencies, [{ id: 'summary', kind: 'interview', text }], transcript);
      try {
        const { answer, dropped } = findingsWithoutHearsay(
          await config.ai.generateStructured({ ...request, workspaceId, identifiers }),
          text,
        );
        // The count, the task, its prompt and the summary's id only: never a quote, a reason or a name (AGENTS.md 1.2).
        if (dropped)
          log.warn(
            {
              'workspace.id': workspaceId,
              'interviews.summary_id': summaryId,
              'credalent.ai.task': 'interviews.mapSummary',
              'credalent.ai.template_version': request.promptVersion,
              'credalent.ai.hearsay_dropped': dropped,
            },
            'meeting summary hearsay finding dropped',
          );
        return { promptVersion: request.promptVersion, answer };
      } catch (error) {
        if (error instanceof BudgetExceeded) return 'budget_exceeded';
        const refused = error instanceof ContentFiltered;
        if (!refused && !REJECTED.some((kind) => error instanceof kind)) throw error;
        // The error's name only: never the summary, the prompt or the answer (AGENTS.md 1.2).
        log.warn({ 'workspace.id': workspaceId, 'error.type': (error as Error).name }, 'meeting summary not analysed');
        return refused ? 'refused' : 'failed';
      }
    },
    retryAt: async (workspaceId, payload, at) => {
      await config.scheduler.schedule(
        SUMMARY_QUEUE,
        newEnvelope(MeetingSummarySubmittedV1, { workspaceId, payload, occurredAt: now() }),
        at,
      );
      log.info({ 'workspace.id': workspaceId }, 'meeting summary analysis rescheduled after the daily token budget');
    },
  };
  return [
    {
      event: MeetingSummarySubmittedV1,
      inbox,
      consumer: 'interviews.summary.analyse',
      handle: (tx, { summaryId }, envelope) => analyseSummary(ports, tx, envelope.workspaceId, summaryId),
    } satisfies Handler<{ summaryId: string; interviewId: string }>,
  ];
}

/**
 * The worker's daily purge of transcript lines past retention (AIV-P2-099): every workspace in its own transaction under
 * its RLS, each purged transcript audited `interview.transcript_purged` (system actor, transcript id, line count) last.
 * Idempotent. Returns counts only.
 */
export function createTranscriptPurgeJob(config: {
  db: Db;
  audit: Pick<AuditContract, 'record'>;
  /** Every workspace's opaque id, suspended ones included: retention runs whatever the workspace's state. */
  workspaceIds(): Promise<string[]>;
  now?: () => Date;
}): () => Promise<{ workspaces: number; transcripts: number }> {
  const ports = {
    transcriptsFor: transcriptStore,
    now: config.now ?? (() => new Date()),
    audit: (tx: Tx, workspaceId: string, entry: { transcriptId: string; lines: number }) =>
      config.audit.record(
        { tx, workspaceId, actor: { type: 'system' } },
        {
          action: 'interview.transcript_purged',
          subject: { type: 'transcript', id: entry.transcriptId },
          after: { lines: entry.lines },
        },
      ),
  };
  return async () => {
    const ids = await config.workspaceIds();
    let transcripts = 0;
    for (const workspaceId of ids)
      transcripts += await withWorkspace(config.db, workspaceId, (tx) => purgeTranscripts(ports, tx, workspaceId));
    return { workspaces: ids.length, transcripts };
  };
}

/**
 * The job an interview belongs to, or null when it is not found, as the system reads it in a worker job's
 * workspace-scoped transaction with no member: the insights read model's interview jobs (AIV-P2-024), wired by the
 * worker. Not authorised itself.
 */
export const readInterviewJobAsSystem = async (tx: Tx, workspaceId: string, interviewId: string) =>
  (await interviewStore(tx).find(workspaceId, interviewId))?.jobId ?? null;

/**
 * Whether the interview's interviewer is `userId` (the job's hiring owner, for the insights read model's hiring manager
 * hours, AIV-P2-026), as the system reads it. Not authorised itself.
 */
export const isInterviewerAsSystem = async (tx: Tx, workspaceId: string, interviewId: string, userId: string | null) =>
  userId !== null && (await interviewStore(tx).find(workspaceId, interviewId))?.interviewerUserId === userId;
