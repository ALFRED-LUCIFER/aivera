import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import type { ApplicationListItem } from '@credalent/intake';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { CANDIDATE_URI } from '@/features/mcp-widgets/domain/candidate';
import { RANKING_URI } from '@/features/mcp-widgets/domain/ranking';
import { toCandidateRows } from '@/features/ranking/domain/ranking';
import { getAssessment } from '@/server/assessment';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { mcpOrigin as origin, mcpTool } from '@/server/mcp';
import {
  getCandidateEvidenceInput,
  getCandidateEvidenceOutput,
  getCandidateEvidenceResult,
  getRankingInput,
  getRankingOutput,
  getRankingResult,
  RANKING_PAGE,
  type RankedRow,
} from '../domain/assessment';
import { countProgress, getJobProgressInput, getJobProgressOutput, getJobProgressResult } from '../domain/progress';

// MCP tools that return candidate data (AIV-P1-233, AIV-P1-234): every export here is one tool (entry-point
// architecture test), each audited `connector.tool_called` (ADR-021 point 5). `evidence.matrix`, as the job's evidence
// by competency: admins, recruiters and hiring owners on a granted job; interviewers see the candidates they interview,
// never a ranking or another candidate's scores. get_job_progress (AIV-P1-246) returns counts only, so it has no entry.

/** The stored job and its client, read in the member's scope: an ungranted job reads as none and is refused. */
async function storedJob(ctx: WorkspaceContext, jobId: string) {
  const job = await getJobs().getJob(ctx, jobId);
  if (!job) throw new ForbiddenError();
  return { jobId: job.id, clientId: job.clientId };
}

/** The approved scoring guide's competency names, by id, when the ranking is on that version; none otherwise. */
async function competencyNames(ctx: WorkspaceContext, jobId: string, rubricVersionId: string) {
  // Not authorised itself: `mcpTool` authorised the job before the handler ran.
  const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
  return new Map(rubric?.id === rubricVersionId ? rubric.competencies.map((c) => [c.id, c.name] as const) : []);
}

/** The job's CV progress (AIV-P1-246): the composition the decision pack's counts use, counted in the domain. */
async function readProgress(
  ctx: WorkspaceContext,
  jobId: string,
  applicants: readonly ApplicationListItem[],
  { evidenceReads = true } = {},
) {
  const personIds = [...new Set(applicants.map((a) => a.personId))];
  const statuses = await getEvidence().listCvStatuses(ctx, jobId, personIds);
  const assessed = (await getAssessment().countAssessed(ctx, [jobId]))[jobId] ?? 0;
  // The ranking's line needs no evidence reads; get_job_progress counts them.
  const pending = evidenceReads ? await getEvidence().countPendingReads(ctx, jobId, personIds) : 0;
  return countProgress(personIds.length, statuses, assessed, pending);
}

/**
 * The job's ranking, a page at a time, as the ranking page orders it (`toCandidateRows`): backed score and claim range
 * with their basis, the row's reason with its citation, and the evidence to request. Everyone assessed is on some page.
 */
// shortcut: one evidence read per listed candidate for its reason's citation (20 a page by default); add an items-by-id
// read to evidence if a page ever needs to be faster.
// shortcut: pages by position, so a reassessment landing between two calls can move a candidate across a page edge;
// carry the ranking's snapshot in the cursor if recruiters page through a ranking that is still being assessed.
export const getRanking = mcpTool(
  'evidence.matrix',
  async (ctx, { jobId, limit, cursor }) => {
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    const ranking = await getAssessment().listRanking(ctx, jobId);
    if (ranking.status === 'awaiting_rubric')
      return getRankingResult(t, origin(), jobId, { rows: [], total: 0, start: 0, awaitingRubric: true });
    const names = await competencyNames(ctx, jobId, ranking.rubricVersionId);
    const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
    const scored = toCandidateRows(applicants, ranking.rows, (id) => names.get(id)).flatMap((row) =>
      row.score ? [{ ...row, score: row.score }] : [],
    );
    const start = Number(cursor ?? 0);
    const rows: RankedRow[] = [];
    for (const { personId, name, score } of scored.slice(start, start + (limit ?? RANKING_PAGE))) {
      const itemId = score.reason?.itemId;
      const cited = itemId
        ? ((await getEvidence().listEvidenceForCandidate(ctx, personId, jobId)).find((i) => i.id === itemId) ?? null)
        : null;
      rows.push({ personId, name, score, cited });
    }
    const progress = await readProgress(ctx, jobId, applicants, { evidenceReads: false });
    return getRankingResult(
      t,
      origin(),
      jobId,
      { rows, total: scored.length, start, awaitingRubric: false },
      progress.stillAssessing > 0 ? progress : null,
    );
  },
  {
    name: 'get_ranking',
    input: getRankingInput,
    output: getRankingOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    // The ranking widget renders the result in ChatGPT and Claude (AIV-P1-238): the MCP Apps link, which both read.
    meta: { ui: { resourceUri: RANKING_URI } },
    resource: (ctx, { jobId }) => storedJob(ctx, jobId),
    audit: ({ jobId }, { candidates }) => ({
      subject: { type: 'job', id: jobId },
      after: { count: candidates.length },
    }),
  },
);

/**
 * One candidate's evidence for one job (AIV-P1-234): each competency's level against the need, what it rests on as
 * references, contradictions, and the gaps to close. Authorised on the stored job of the candidate's application: a
 * job they did not apply to, or another workspace's candidate, is refused with nothing about them.
 */
export const getCandidateEvidence = mcpTool(
  'evidence.matrix',
  async (ctx, { candidateId, jobId }) => {
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    const applicant = (await getIntake().listApplicationsForJob(ctx, jobId)).find((a) => a.personId === candidateId);
    // `resource` has found the application in this transaction already; this only narrows the type.
    if (!applicant) throw new ForbiddenError();
    const show = (assessed: Parameters<typeof getCandidateEvidenceResult>[4]) =>
      getCandidateEvidenceResult(t, origin(), { candidateId, jobId }, applicant.displayName, assessed);
    // Not authorised itself: `mcpTool` authorised the job before the handler ran.
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    if (!rubric) return show('awaiting_rubric');
    const latest = await getAssessment().getLatestAssessment(ctx, candidateId, jobId);
    // Only a result on the approved scoring guide is shown; one on an earlier version is not assessed yet here.
    if (latest?.rubricVersionId !== rubric.id) return show('reading');
    return show({
      backedScore: latest.backedScore,
      upperBound: latest.upperBound,
      results: latest.competencies,
      names: new Map(rubric.competencies.map((c) => [c.id, c.name] as const)),
      evidence: await getEvidence().listEvidenceForCandidate(ctx, candidateId, jobId),
    });
  },
  {
    name: 'get_candidate_evidence',
    input: getCandidateEvidenceInput,
    output: getCandidateEvidenceOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    // The candidate card renders the result in ChatGPT and Claude (AIV-P1-239), as get_ranking's widget does.
    meta: { ui: { resourceUri: CANDIDATE_URI } },
    // SAFETY: the job is the stored application's, never the input's alone: see "A candidate from another job" in
    // assessment.test.ts.
    // shortcut: reads the job's whole applicant list to find one, as the profile does; add a single-application read
    // to intake past ~500 applicants.
    resource: async (ctx, { candidateId, jobId }) => {
      const job = await storedJob(ctx, jobId);
      const applied = (await getIntake().listApplicationsForJob(ctx, job.jobId)).some(
        (a) => a.personId === candidateId,
      );
      if (!applied) throw new ForbiddenError();
      return job;
    },
    audit: ({ candidateId, jobId }) => ({ subject: { type: 'candidate', id: candidateId }, after: { jobId } }),
  },
);

/**
 * How far Credalent is with a job's CVs (AIV-P1-246): received, being read, assessed, unreadable, failed and evidence
 * reads still running, counts only, never who. Unreadable and failed CVs are retried by a person on the job's page in
 * Credalent, never from the chat. The ranking's roles: interviewers are refused.
 */
export const getJobProgress = mcpTool(
  'evidence.matrix',
  async (ctx, { jobId }) => {
    const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return getJobProgressResult(t, `${origin()}/app/jobs/${jobId}`, await readProgress(ctx, jobId, applicants));
  },
  {
    name: 'get_job_progress',
    input: getJobProgressInput,
    output: getJobProgressOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    resource: (ctx, { jobId }) => storedJob(ctx, jobId),
  },
);
