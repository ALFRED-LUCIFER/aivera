// Builds the assessment module for an app (ADR-002: only apps import this).
import type { AuditContract } from '@credalent/audit';
import type { Db, Tx } from '@credalent/db';
import { withWorkspace } from '@credalent/db/with-workspace';
import type { Handler } from '@credalent/db/consumer';
import { uuidv7 } from '@credalent/db/uuidv7';
import { ContradictionResolvedV1, EvidenceMappedV1, EvidenceRecordedV1 } from '@credalent/evidence';
import { RubricApprovedV1, type JobsContract } from '@credalent/jobs';
import type { WorkspacesContract } from '@credalent/workspaces';
import { assessmentUseCases, type Ports } from './application/assessment.ts';
import { explainUseCases, type ExplainPorts } from './application/explain.ts';
import { feedbackUseCases, type FeedbackPorts } from './application/feedback.ts';
import { draftGuide, type GuidePorts } from './application/guide.ts';
import { firstPassUseCases, type FirstPassPorts } from './application/firstPass.ts';
import { questionUseCases, type QuestionPorts } from './application/questions.ts';
import { scoreChangeUseCases, type ScoreChangePorts } from './application/scoreChange.ts';
import { tradeoffUseCases, type TradeoffPorts } from './application/tradeoffs.ts';
import { assessForJob, type WorkerPorts } from './application/worker.ts';
import type { AssessmentContract, QualitySignals } from './contracts/index.ts';
import { feedbackStore } from './infrastructure/feedback.ts';
import { qualityCounts } from './infrastructure/quality.ts';
import { assessmentStore, explanationStore, firstPassStore, questionStore } from './infrastructure/repository.ts';
import { inbox } from './infrastructure/schema.ts';

/** The queue the relay sends evidence and rubric changes to for scoring (infra/modules/messaging.bicep). */
export const ASSESSMENT_QUEUE = 'assessment';

const auditWith =
  (audit: Pick<AuditContract, 'record'>): Ports['auditScoreChange'] =>
  ({ tx, workspaceId, userId }, change) =>
    audit.record(
      { tx, workspaceId, actor: userId === null ? { type: 'system' } : { type: 'user', id: userId } },
      {
        action: 'score.changed',
        subject: { type: 'candidate', id: change.candidateId },
        note: change.note ?? 'Assessed from the evidence against the approved rubric version.',
        ...(change.before && { before: change.before }),
        after: change.after,
      },
    );

const notWired = async (): Promise<never> => {
  throw new Error('Interview-based score changes are not wired in this app');
};

const questionsNotWired = async (): Promise<never> => {
  throw new Error('Suggested interview questions are not wired in this app');
};

/** `now` is the injected clock (AGENTS.md 3.9); tests pass a fixed one. */
export function createAssessment(
  workspaces: Pick<WorkspacesContract, 'authorize' | 'getWorkspace'>,
  audit: Pick<AuditContract, 'record' | 'listFor'>,
  jobs: Pick<JobsContract, 'getJob' | 'getApprovedRubric'>,
  now: () => Date = () => new Date(),
  // Fails closed: with no resolver a hiring owner or interviewer reads no assessment (intake's resolver, AIV-P1-091).
  candidateJob: Ports['candidateJob'] = async () => null,
  // Intake's candidatesForJob, so the ranking lists only current applicants (AIV-P1-018).
  applicants?: Ports['applicants'],
  // The model, rubric names, evidence and identifiers behind `explainRanking` (AIV-P1-033); without them it throws.
  explain?: Pick<ExplainPorts, 'ai' | 'approvedRubric' | 'evidence' | 'identifiersOf'>,
  // The evidence read and the interview lookup behind interview-based score changes (AIV-P1-117); without them they throw.
  scoreChange?: Pick<ScoreChangePorts, 'evidenceForJob' | 'interviewOf'>,
  // The model, rubric meanings, evidence, identifiers, mapping checks and job behind the suggested questions (AIV-P1-113); without them they throw.
  questions?: Pick<QuestionPorts, 'ai' | 'approvedRubric' | 'evidence' | 'identifiersOf' | 'changes' | 'jobOf'>,
  // The model, rubric names, evidence and identifiers behind a comparison's trade-offs (AIV-P1-047); without them it throws.
  tradeoffs?: Pick<TradeoffPorts, 'ai' | 'approvedRubric' | 'evidence' | 'identifiersOf'>,
  // The interviews module's meeting-summary proposals, for feedback on them (AIV-P1-126); without it that feedback is refused.
  proposalOf?: FeedbackPorts['proposalOf'],
  // Evidence's readJobEvidenceAsSystem, for the job's evidence by competency (AIV-P1-105); without it that read throws.
  jobEvidence?: Ports['jobEvidence'],
): AssessmentContract {
  const base: Ports = {
    storeFor: assessmentStore,
    authorize: (ctx, action, resource) => workspaces.authorize(ctx, action, resource),
    isSyntheticWorkspace: async (ctx) => (await workspaces.getWorkspace(ctx))?.synthetic === true,
    candidateJob,
    ...(applicants && { applicants }),
    ...(jobEvidence && { jobEvidence }),
    rankingJob: async (ctx, jobId) => {
      const job = await jobs.getJob(ctx, jobId);
      if (!job) return null;
      const approved = await jobs.getApprovedRubric(ctx, jobId);
      return { resource: { jobId: job.id, clientId: job.clientId }, approvedVersionId: approved?.id ?? null };
    },
    auditScoreChange: auditWith(audit),
    scoreChanges: async ({ tx, workspaceId }, candidateId) =>
      (await audit.listFor(workspaceId, { type: 'candidate', id: candidateId }, { tx }))
        .filter((e) => e.action === 'score.changed')
        .map((e) => ({ ...e, actorId: e.actor.type === 'system' ? null : e.actor.id })),
    newId: () => uuidv7(),
    now,
  };
  return {
    ...assessmentUseCases(base),
    ...firstPassUseCases({ ...base, firstPassFor: firstPassStore }),
    explainRanking: explain
      ? explainUseCases({ ...base, ...explain, explanationsFor: explanationStore }).explainRanking
      : async () => {
          throw new Error('Ranking explanations are not wired in this app');
        },
    ...(scoreChange
      ? scoreChangeUseCases({ ...base, ...scoreChange })
      : { previewScoreChange: notWired, applyScoreChange: notWired }),
    ...(questions
      ? questionUseCases({ ...base, ...questions, questionsFor: questionStore })
      : { getSuggestedQuestions: questionsNotWired, suggestInterviewQuestions: questionsNotWired }),
    ...feedbackUseCases({
      ...base,
      explanationsFor: explanationStore,
      feedbackFor: feedbackStore,
      ...(proposalOf && { proposalOf }),
      auditFeedback: (ctx, feedbackId, after) =>
        audit.record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
          { action: 'ai_feedback.recorded', subject: { type: 'ai_feedback', id: feedbackId }, after },
        ),
    }),
    compareTradeoffs: tradeoffs
      ? tradeoffUseCases({ ...base, ...tradeoffs }).compareTradeoffs
      : async () => {
          throw new Error('Comparison trade-offs are not wired in this app');
        },
  };
}

/**
 * One stored assessment by id, as the system in a workspace-scoped transaction with no member: for the decision pack's
 * summary job (AIV-P2-011), which reads the snapshot a pack member joined with. Unauthorised: the worker reads only the
 * ids a pack in the same workspace holds.
 */
export const readAssessmentAsSystem = (tx: Tx, workspaceId: string, id: string) =>
  assessmentStore(tx).byId(workspaceId, id);

/**
 * Drafts one interview's guide (AIV-P2-003) as the system, in the worker's workspace transaction: the interviews
 * module's guide job calls it after `InterviewScheduled.v1`. The jobs, evidence and candidates reads come from the
 * worker's composition root; `ai` undefined (no model) drafts a failed guide.
 */
export const createGuideDrafter =
  (config: Omit<GuidePorts, 'latest'>) => (tx: Tx, workspaceId: string, input: Parameters<typeof draftGuide>[3]) =>
    draftGuide(
      { ...config, latest: (t, w, candidateId, jobId) => assessmentStore(t).latest(w, candidateId, jobId) },
      tx,
      workspaceId,
      input,
    );

/** The operator console's AI quality read (AIV-P1-127) on the app's pool: one workspace-scoped transaction per call. */
export function createQualitySignals(db: Db): QualitySignals {
  return {
    countsFor: (workspaceId, since) => withWorkspace(db, workspaceId, (tx) => qualityCounts(tx, workspaceId, since)),
  };
}

/** Who applied to what, read in the worker's transaction (the intake module's `createApplicationReads`). */
type ApplicationsPort = {
  jobsForCandidate(tx: Tx, workspaceId: string, candidateId: string): Promise<string[]>;
  candidatesForJob(tx: Tx, workspaceId: string, jobId: string): Promise<string[]>;
  submittedToClient: FirstPassPorts['submittedToClient'];
};

type WorkerConfig = {
  audit: Pick<AuditContract, 'record'>;
  approvedRubric: WorkerPorts['approvedRubric'];
  evidenceForJob: WorkerPorts['evidenceForJob'];
  applications: ApplicationsPort;
  ai?: FirstPassPorts['ai'];
  identifiersOf: FirstPassPorts['identifiersOf'];
  now?: () => Date;
};

const workerPorts = (config: WorkerConfig): WorkerPorts => ({
  storeFor: assessmentStore,
  auditScoreChange: auditWith(config.audit),
  approvedRubric: config.approvedRubric,
  evidenceForJob: config.evidenceForJob,
  firstPassFor: firstPassStore,
  ai: config.ai,
  identifiersOf: config.identifiersOf,
  submittedToClient: config.applications.submittedToClient,
  newId: () => uuidv7(),
  now: config.now ?? (() => new Date()),
});

type ReassessConfig = WorkerConfig & { db: Db; workspaceIds(): Promise<string[]> };

/**
 * A one-off re-assessment, as the system, of the candidates `pick` lists, one job per workspace-scoped transaction,
 * through the same path as the queue's jobs. Each new result is audited as a score change with `note`, the last write
 * of its transaction; a rerun finds nothing left and writes nothing.
 */
const reassessJob =
  (config: ReassessConfig, pick: 'legacy' | 'rescorable', note: string) =>
  async (): Promise<{ workspaces: number; jobsChecked: number }> => {
    const ports = workerPorts(config);
    const ids = await config.workspaceIds();
    // Jobs checked, not jobs written: a job whose rubric is no longer approved is skipped by assessForJob and stays
    // listed, so a rerun checks it again; its results keep what they hold until its next approved version.
    let jobsChecked = 0;
    for (const workspaceId of ids) {
      const legacy = await withWorkspace(config.db, workspaceId, (tx) => assessmentStore(tx)[pick](workspaceId));
      for (const { jobId, candidateIds } of legacy) {
        await withWorkspace(config.db, workspaceId, (tx) =>
          assessForJob(ports, tx, workspaceId, jobId, candidateIds, {
            cause: 'rubric',
            causeId: jobId,
            // shortcut: an English literal, as the classifier note above; key it in en.json when audit notes are translated.
            note,
          }),
        );
        jobsChecked += 1;
      }
    }
    return { workspaces: ids.length, jobsChecked };
  };

/** The one-off backfill of verified levels (AIV-P1-263): every candidate whose latest result predates them. */
export const createVerifiedBackfillJob = (config: ReassessConfig) =>
  reassessJob(config, 'legacy', 'Re-assessed with the current scoring to add the verified share.');

/**
 * The one-off re-score after the cap at the level needed (AIV-P1-271): every candidate whose latest result holds scores
 * other than today's formula gives its own competencies, so a ranking never mixes the two formulas for long.
 */
export const createCappedRescoreJob = (config: ReassessConfig) =>
  reassessJob(
    config,
    'rescorable',
    'Re-assessed with the capped scoring: 100 means the work meets every level the job asked for.',
  );

/**
 * The `assessment` queue's worker jobs (AIV-P1-031): each scores the candidates an event touches against the job's
 * approved rubric version and stores a result only when it changed, as the system in the envelope's workspace.
 * `EvidenceMapped.v1` scores that candidate for that job; `RubricApproved.v1` and `EvidenceRecorded.v1` reach this
 * queue only while evidence mapping is off (apps/backend/worker), and score every applicant of the job, or every job of the
 * candidate. Each also makes the stored result's first pass (AIV-P1-020): its "What it rests on" line through `ai` (none
 * without a model) with the person's identifiers redacted. The jobs, evidence, intake and candidates reads come from the
 * worker's composition root.
 */
export function createAssessmentHandlers(config: WorkerConfig): Handler<unknown>[] {
  const ports = workerPorts(config);
  return [
    {
      event: EvidenceMappedV1,
      inbox,
      consumer: 'assessment.evidence-mapped',
      handle: (tx, { candidateId, jobId, rubricVersionId, mappingId, classifierVersion }, envelope) =>
        assessForJob(
          ports,
          tx,
          envelope.workspaceId,
          jobId,
          [candidateId],
          {
            cause: 'evidence',
            causeId: mappingId,
            // shortcut: an English literal the score history shows as stored, like the default note above; key both in
            // en.json when audit notes are translated (Arabic, AIV-P5).
            ...(classifierVersion && { note: `repository re-read: classifier version ${classifierVersion}` }),
          },
          rubricVersionId,
        ),
    } satisfies Handler<{
      candidateId: string;
      jobId: string;
      rubricVersionId: string;
      mappingId: string;
      classifierVersion?: number | undefined;
    }>,
    {
      event: ContradictionResolvedV1,
      inbox,
      consumer: 'assessment.contradiction-resolved',
      handle: (tx, { candidateId, jobId, rubricVersionId, comparisonId }, envelope) =>
        assessForJob(
          ports,
          tx,
          envelope.workspaceId,
          jobId,
          [candidateId],
          { cause: 'contradiction', causeId: comparisonId },
          rubricVersionId,
        ),
    } satisfies Handler<{ candidateId: string; jobId: string; rubricVersionId: string; comparisonId: string }>,
    {
      event: RubricApprovedV1,
      inbox,
      consumer: 'assessment.rubric-approved',
      handle: async (tx, { jobId, rubricVersionId }, envelope) =>
        assessForJob(
          ports,
          tx,
          envelope.workspaceId,
          jobId,
          await config.applications.candidatesForJob(tx, envelope.workspaceId, jobId),
          { cause: 'rubric', causeId: rubricVersionId },
        ),
    } satisfies Handler<{ jobId: string; rubricVersionId: string; supersededVersionId: string | null }>,
    {
      event: EvidenceRecordedV1,
      inbox,
      consumer: 'assessment.evidence-recorded',
      async handle(tx, { candidateId, sourceId }, envelope) {
        for (const jobId of await config.applications.jobsForCandidate(tx, envelope.workspaceId, candidateId))
          await assessForJob(ports, tx, envelope.workspaceId, jobId, [candidateId], {
            cause: 'evidence',
            causeId: sourceId,
          });
      },
    } satisfies Handler<{ candidateId: string; sourceId: string; itemIds: string[] }>,
  ];
}
