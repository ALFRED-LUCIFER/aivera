// Builds the assistant module for an app (ADR-002: only apps and test suites import this). Every read and command goes
// through another module's contract with the member's own context: this module writes only its own schema.
import type { AiClient } from '@credalent/ai';
import type { AssessmentContract } from '@credalent/assessment';
import type { AuditContract } from '@credalent/audit';
import type { CandidatesContract } from '@credalent/candidates';
import { uuidv7 } from '@credalent/db/uuidv7';
import type { DecisionsContract } from '@credalent/decisions';
import type { EvidenceContract, EvidenceItemView } from '@credalent/evidence';
import type { IntakeContract } from '@credalent/intake';
import type { InterviewsContract, InterviewView } from '@credalent/interviews';
import type { ApprovedRubricReads, JobsContract } from '@credalent/jobs';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { assistantUseCases } from './application/assistant.ts';
import type { EvidenceRead, InterviewRead } from './application/tools.ts';
import type { AssistantContract } from './contracts/index.ts';
import { assistantStore } from './infrastructure/repository.ts';

export type AssistantDeps = {
  workspaces: Pick<WorkspacesContract, 'authorize'>;
  jobs: Pick<JobsContract, 'getJob' | 'getApprovedRubric' | 'listJobs' | 'listJobsForDesk'>;
  approvedRubric: ApprovedRubricReads;
  assessment: Pick<AssessmentContract, 'listRanking' | 'getLatestAssessment' | 'interviewGaps'>;
  evidence: Pick<
    EvidenceContract,
    'listEvidenceForCandidate' | 'getEvidenceItem' | 'getOpenRequest' | 'createDraftRequest'
  >;
  candidates: Pick<CandidatesContract, 'getPerson' | 'listPeople'>;
  intake: Pick<IntakeContract, 'listNewApplications'>;
  interviews: Pick<InterviewsContract, 'listInterviews' | 'getInterview' | 'planNextRound' | 'getRoundPlan'>;
  decisions: Pick<DecisionsContract, 'getPack'>;
  audit: Pick<AuditContract, 'record'>;
  ai: Pick<AiClient, 'generateStructured'>;
  /** The member's display name for the confirmation's audit note (the identity module). */
  memberName: (userId: string) => Promise<string | null>;
  /** The injected clock (AGENTS.md 3.9); tests pass a fixed one. */
  now?: () => Date;
};

const item = (i: EvidenceItemView): EvidenceRead => ({
  id: i.id,
  candidateId: i.candidateId,
  excerpt: i.excerpt,
  limit: i.limit,
  strength: i.strength,
  provenance: i.provenance,
  sourceKind: i.source.kind,
  sourceLabel: i.source.label,
});
const interview = (i: InterviewView): InterviewRead => ({
  id: i.id,
  jobId: i.jobId,
  candidateId: i.candidateId,
  round: i.round,
  status: i.status,
});
const person = (p: { id: string; displayName: string; emails: string[]; phones: string[] }) => ({
  id: p.id,
  name: p.displayName,
  emails: p.emails,
  phones: p.phones,
});

export function createAssistant(deps: AssistantDeps): AssistantContract {
  const { jobs, assessment, evidence, candidates, interviews } = deps;
  const ranking = async (ctx: WorkspaceContext, jobId: string) => {
    const r = await assessment.listRanking(ctx, jobId);
    return r.status === 'ranked' ? r.rows.map((row) => ({ ...row, leadItemId: row.cited?.itemId ?? null })) : [];
  };
  return assistantUseCases({
    storeFor: assistantStore,
    authorize: (ctx, action) => deps.workspaces.authorize(ctx, action),
    reads: {
      job: async (ctx, jobId) => {
        const job = await jobs.getJob(ctx, jobId);
        return job && { id: job.id, title: job.title, stage: job.stage };
      },
      rubric: async (ctx, jobId) => {
        // getApprovedRubric authorises the job; the reads give the competencies' ids.
        const approved = await jobs.getApprovedRubric(ctx, jobId);
        const withIds = approved && (await deps.approvedRubric.approvedRubric(ctx.tx, ctx.workspaceId, jobId));
        return approved && withIds
          ? { id: withIds.id, version: approved.version, competencies: withIds.competencies }
          : null;
      },
      ranking,
      assessment: async (ctx, candidateId, jobId) =>
        (await assessment.getLatestAssessment(ctx, candidateId, jobId))?.competencies.map((c) => ({
          competencyId: c.competencyId,
          provenLevel: c.proven.level,
          claimedLevel: c.claimedLevel,
        })) ?? null,
      evidence: async (ctx, candidateId, jobId) =>
        (await evidence.listEvidenceForCandidate(ctx, candidateId, jobId)).map(item),
      evidenceItem: async (ctx, itemId) => {
        const found = await evidence.getEvidenceItem(ctx, itemId);
        return found && item(found);
      },
      // shortcut: reads every person to find who the question names; add a by-name read to candidates when a
      // workspace holds thousands.
      people: async (ctx) => (await candidates.listPeople(ctx)).map(person),
      person: async (ctx, id) => {
        const found = await candidates.getPerson(ctx, id);
        return found && person(found);
      },
      interviews: async (ctx, of) => {
        const all = of
          ? [
              ...(await interviews.listInterviews(ctx, 'ongoing')),
              ...(await interviews.listInterviews(ctx, 'completed')),
            ]
          : await interviews.listInterviews(ctx, 'ongoing');
        return all.filter((i) => !of || (i.candidateId === of.candidateId && i.jobId === of.jobId)).map(interview);
      },
      interview: async (ctx, id) => {
        const found = await interviews.getInterview(ctx, id);
        return found && interview(found);
      },
      pack: async (ctx, packId) => {
        const pack = await deps.decisions.getPack(ctx, packId);
        return (
          pack && {
            id: pack.id,
            name: pack.name,
            jobId: pack.jobId,
            candidateIds: pack.members.map((m) => m.candidateId),
          }
        );
      },
      deskJobs: async (ctx) =>
        (await jobs.listJobsForDesk(ctx)).map((j) => ({
          id: j.id,
          title: j.title,
          stage: j.stage,
          rubric: j.rubric.approved ? 'approved' : (j.rubric.latest ?? 'not started'),
          coveragePercent: j.coveragePercent,
        })),
      inbox: async (ctx) => {
        const open = (await jobs.listJobs(ctx)).filter((j) => j.stage !== 'closed');
        const out = [];
        for (const j of open)
          out.push({
            jobId: j.id,
            title: j.title,
            personIds: [...new Set((await deps.intake.listNewApplications(ctx, j.id)).map((a) => a.personId))],
          });
        return out;
      },
    },
    commands: {
      planNextRound: async (ctx, interviewId) => void (await interviews.planNextRound(ctx, interviewId)),
      createDraftRequest: async (ctx, candidateId, jobId) =>
        void (await evidence.createDraftRequest(ctx, { candidateId, jobId })),
      hasOpenRequest: async (ctx, candidateId, jobId) =>
        (await evidence.getOpenRequest(ctx, candidateId, jobId)) !== null,
      roundQuestions: async (ctx, jobId, candidateId, round) => {
        const plan = await interviews.getRoundPlan(ctx, jobId);
        const planned = plan?.rounds[round - 1];
        if (!planned) return null;
        // A round names its competencies, or tests the candidate's evidence gaps (interviews' createInterview).
        return planned.competencyIds?.length || (await assessment.interviewGaps(ctx, candidateId, jobId)).length;
      },
    },
    ai: deps.ai,
    auditConfirmed: (ctx, proposal, note) =>
      deps.audit.record(
        { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
        {
          action: 'assistant.confirmed',
          subject: { type: 'candidate', id: proposal.action.candidateId },
          note,
          after: { proposalId: proposal.id, jobId: proposal.action.jobId, type: proposal.action.type },
        },
      ),
    memberName: async (ctx) => (await deps.memberName(ctx.userId)) ?? 'a member',
    now: deps.now ?? (() => new Date()),
    newId: () => uuidv7(),
  });
}
