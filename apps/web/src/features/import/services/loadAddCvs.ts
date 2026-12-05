import { countProgress } from '@/features/mcp/domain/progress.ts';
import { toCandidateRows } from '@/features/ranking/domain/ranking.ts';
import { getAssessment } from '@/server/assessment';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getApprovedRubricReads } from '@/server/jobs';
import { getCandidates } from '@/server/people';
import { inActiveWorkspace } from '@/server/workspace';
import { addCvsView, batchSummary, withoutCv, type AddCvsView } from '../domain/addCvs.ts';

/**
 * Where the job's CVs stand (AIV-P1-267): the job progress counts as get_job_progress counts them (AIV-P1-246) and the
 * ranking's rows. Intake, evidence and assessment each check the member's role and job scope; the page reaches here
 * only for admins and recruiters. Null with no workspace.
 */
export async function loadAddCvs(jobId: string): Promise<AddCvsView | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
    const ranking = await getAssessment().listRanking(ctx, jobId);
    const personIds = [...new Set(applicants.map((a) => a.personId))];
    const statuses = await getEvidence().listCvStatuses(ctx, jobId, personIds);
    // Read only after listRanking authorised the job, as the ranking page does: "Read against the 11 skills".
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    // The results page's duplicate rule over the newest save's people: workspace-wide, never another workspace's.
    // detectDuplicates is admins' and recruiters' only: the page lets no other role this far (its forbidden() guard).
    const latest = await getIntake().latestBatch(ctx, jobId);
    const batch = latest && batchSummary(latest, await getCandidates().detectDuplicates(ctx, latest.personIds));
    return { applicants, ranking, personIds, statuses, skills: rubric?.competencies.length ?? null, batch };
  });
  if (!result) return null;
  const { applicants, ranking, personIds, statuses, skills, batch } = result.value;
  const ranked = ranking.status === 'ranked' ? ranking.rows : [];
  // Competency names are not shown here, so none is looked up.
  const rows = toCandidateRows(applicants, ranked, () => undefined);
  const view = addCvsView(
    rows,
    applicants.map((a) => a.receivedAt),
    {
      // Evidence reads still running do not hold the page back: get_job_progress reports them, this page does not.
      ...countProgress(personIds.length, statuses, ranked.length, 0),
      withoutCv: withoutCv(applicants, statuses, new Set(ranked.map((r) => r.candidateId)), new Date()),
    },
    { awaitingRubric: ranking.status === 'awaiting_rubric', skills },
  );
  return { ...view, batch };
}
