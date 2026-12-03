import { createAudit } from '@credalent/audit/composition';
import type { InsightsContract, RoleEvidence } from '@credalent/insights';
import { createInsights } from '@credalent/insights/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
import { getAssessment } from './assessment';
import { getDb } from './db';
import { getApprovedRubricReads, getJobs } from './jobs';
import { getWorkspaces } from './workspace';

/**
 * Every open job with an approved rubric, its competencies and its ranking's strength words (AIV-P2-026), for evidence
 * coverage and thin evidence. Jobs and assessment authorise their own reads in the member's transaction; the rubric is
 * read only after `evidenceByCompetency` authorised the job, and only when it is the version the ranking is on.
 */
export async function rolesEvidence(ctx: WorkspaceContext): Promise<RoleEvidence[]> {
  const jobs = (await getJobs().listJobsForDesk(ctx)).filter((job) => job.stage !== 'closed' && job.rubric.approved);
  const roles: RoleEvidence[] = [];
  // One after another: the reads share the request's transaction.
  // shortcut: two reads per approved job; batch them when a workspace runs more than a few dozen open jobs.
  for (const job of jobs) {
    const matrix = await getAssessment().evidenceByCompetency(ctx, job.id);
    if (matrix.status !== 'ranked') continue;
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, job.id);
    if (rubric?.id !== matrix.rubricVersionId) continue;
    roles.push({
      jobId: job.id,
      jobTitle: job.title,
      competencies: rubric.competencies.map((c) => ({ id: c.id, name: c.name, weightPercent: c.weightPercent })),
      ranked: matrix.rows,
    });
  }
  return roles;
}

let insights: InsightsContract | undefined;
/** The app's one insights module instance (AIV-P2-025); every call takes the request context from `inActiveWorkspace`. */
export const getInsights = (): InsightsContract =>
  (insights ??= createInsights(getWorkspaces(), createAudit(getDb()), rolesEvidence));
