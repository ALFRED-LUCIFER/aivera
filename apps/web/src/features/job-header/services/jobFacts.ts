import type { WorkspaceContext } from '@credalent/workspaces';
import { getAssessment } from '@/server/assessment';
import { getDecisions } from '@/server/decisions';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { latestRound, type JobFacts } from '../domain/jobHeader.ts';

/** A job's facts as read, with "Evidence found": the assessed candidates with a competency backed by evidence. */
export type ReadFacts = Omit<JobFacts, 'approved'> & { backed: number };

/**
 * The facts each job's steps are derived from (AIV-P1-279), for the job header and the Jobs list alike (AIV-P1-283), so
 * the two never disagree. Read through each contract in the context's transaction, one after another; every job must
 * be one the context can see. Composed here: jobs imports neither assessment, intake, interviews nor decisions.
 * shortcut: one ranking read and one applications count per job, and the workspace's interviews; add per-job counts to
 * assessment, intake and interviews when a workspace holds hundreds of open jobs.
 */
export async function loadJobFacts(ctx: WorkspaceContext, jobIds: readonly string[]): Promise<Map<string, ReadFacts>> {
  const facts = new Map<string, ReadFacts>();
  if (!jobIds.length) return facts;
  // A completed interview is one whose scorecard is in (AIV-P1-172); every role may list them, an interviewer only
  // their own.
  const interviews = [
    ...(await getInterviews().listInterviews(ctx, 'ongoing')),
    ...(await getInterviews().listInterviews(ctx, 'completed')),
  ];
  // Interviewers may not read packs (`pack.view`).
  // shortcut: an interviewer's facts hold their own interviews and no packs, so their Decision step stays Not started
  // and the round state is theirs; give interviewers job-level counts from the contracts if they act on the stepper.
  const packs = ctx.role === 'interviewer' ? [] : await getDecisions().listWorkspacePacks(ctx);
  for (const id of jobIds) {
    // The ranking lists the candidates assessed on the approved version who still apply (`countAssessed`'s count). A
    // backed competency is one proven at level 1 or above: claims alone count zero (AGENTS.md 1.6).
    const ranking = await getAssessment().listRanking(ctx, id);
    const rows = ranking.status === 'ranked' ? ranking.rows : [];
    const ofJob = interviews.filter((i) => i.jobId === id);
    const jobPacks = packs.filter((p) => p.jobId === id);
    facts.set(id, {
      assessed: rows.length,
      backed: rows.filter((r) => r.skills.some((s) => s.proven > 0)).length,
      imported: await getIntake().countApplications(ctx, id),
      round: latestRound(ofJob),
      packReady: jobPacks.some((p) => p.status === 'ready'),
      decided: jobPacks.some((p) => p.status === 'decided'),
    });
  }
  return facts;
}
