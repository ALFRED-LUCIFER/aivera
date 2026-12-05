import type { RankingRow } from '@credalent/assessment';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import { getAssessment } from '@/server/assessment';
import { getIdentity } from '@/server/auth';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { bandPositions, tiedRank } from '@/features/ranking/domain/ranking.ts';
import {
  historyInput,
  historyView,
  rolesView,
  type HistoryView,
  type RoundRef,
  type RoleFit,
  type RolesView,
} from '../domain/history.ts';

/**
 * The score history with names. `scoreHistory` authorises the job for the member first (`candidate.view`); a round is
 * read only through `getInterview`, so an interview the member may not open shows none.
 */
async function historyIn(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<HistoryView> {
  const steps = await getAssessment().scoreHistory(ctx, candidateId, jobId);
  if (steps.length === 0) return [];
  const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
  const rounds = new Map<string, RoundRef>();
  const members = new Map<string, string>();
  // shortcut: one read per interview and per member in the history; a candidate has a handful of each.
  for (const step of steps) {
    if (step.kind === 'interview' && !rounds.has(step.interviewId)) {
      const interview = await getInterviews().getInterview(ctx, step.interviewId);
      if (interview) rounds.set(step.interviewId, { round: interview.round, roundName: interview.roundName });
    }
    if (step.actorId && step.actorId !== ctx.userId && !members.has(step.actorId)) {
      const user = await getIdentity().getUser(step.actorId, ctx);
      members.set(step.actorId, user?.displayName ?? user?.email ?? '');
    }
  }
  return historyView(steps, {
    names: new Map(rubric?.competencies.map((c) => [c.id, c.name])),
    rounds,
    members,
    you: ctx.userId,
  });
}

/**
 * "Interview history and score changes" on a candidate's evidence profile (AIV-P1-046), from the audit log's score
 * changes. Null with no workspace or a malformed id; a member not granted the job gets the 403 page.
 */
export async function loadHistory(candidateId: string, jobId: string): Promise<HistoryView | null> {
  const parsed = historyInput.safeParse({ candidateId, jobId });
  if (!parsed.success) return null;
  const result = await inActiveWorkspace((ctx) => historyIn(ctx, parsed.data.candidateId, parsed.data.jobId));
  return result && result.value;
}

/**
 * The "Audit trail" card of an interview's scorecard page (AIV-P2-006): its candidate's score history for its job.
 * Null with no workspace, a malformed id, or an interview the member may not see.
 */
export async function loadInterviewHistory(interviewId: string): Promise<HistoryView | null> {
  if (!z.uuid().safeParse(interviewId).success) return null;
  const result = await inActiveWorkspace(async (ctx) => {
    const interview = await getInterviews().getInterview(ctx, interviewId);
    return interview && historyIn(ctx, interview.candidateId, interview.jobId);
  });
  return result && result.value;
}

const pick = ({ rank, backedScore, upperBound, meetsNeed, competencyCount }: RankingRow) => ({
  rank,
  backedScore,
  upperBound,
  meetsNeed,
  competencyCount,
});

/**
 * "Across your jobs" on a candidate's evidence profile (AIV-P1-046): every job the member may see that the person
 * applied to, with their rank and score there. `listJobs` holds the member's job scope (a hiring owner or interviewer
 * sees only the jobs granted to them), and intake and assessment authorise each job again. Null with no workspace or a
 * malformed id.
 */
// shortcut: one applicant list and one ranking read per job the member sees, as Candidates (all jobs) reads them; add a
// jobs-for-a-person read to intake when a workspace runs dozens of jobs.
export async function loadRoles(candidateId: string): Promise<RolesView | null> {
  if (!z.uuid().safeParse(candidateId).success) return null;
  const result = await inActiveWorkspace(async (ctx) => {
    const jobs = await getJobs().listJobs(ctx);
    const applied: { jobId: string; title: string; fit: RoleFit }[] = [];
    for (const job of jobs) {
      const applicants = await getIntake().listApplicationsForJob(ctx, job.id);
      if (!applicants.some((a) => a.personId === candidateId)) continue;
      const ranking = await getAssessment().listRanking(ctx, job.id);
      const row = ranking.status === 'ranked' && ranking.rows.find((r) => r.candidateId === candidateId);
      const fit: RoleFit =
        ranking.status === 'awaiting_rubric'
          ? { status: 'awaiting_rubric' }
          : row
            ? // A claims-only row reads its band's positions, as on the ranking (AIV-P1-277).
              {
                status: 'scored',
                ...pick(row),
                ...tiedRank(row, bandPositions(ranking.rows)),
                ranked: ranking.rows.length,
              }
            : { status: 'not_scored' };
      applied.push({ jobId: job.id, title: job.title, fit });
    }
    return rolesView(candidateId, jobs.length, applied);
  });
  return result && result.value;
}
