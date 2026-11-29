import { getInterviews } from '@/server/interviews';
import { getApprovedRubricReads } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import type { RoundPlanData } from '../domain/roundPlan.ts';

/**
 * A job's interview rounds (AIV-P2-096), or with `jobId` null the workspace default, read through the interviews
 * contract's `getRoundPlan`, which authorises the member: null for a job they cannot see (or no workspace); a 403 for a
 * non-admin asking for the default. The rubric read is unauthorised and runs only after it. A round's competencies
 * not in the approved rubric (a re-approved rubric has new ids) are dropped, so they never block a save.
 */
export async function loadRoundPlan(jobId: string | null): Promise<RoundPlanData | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const plan = await getInterviews().getRoundPlan(ctx, jobId);
    if (!plan) return null;
    const rubric = jobId && (await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId));
    const competencies = rubric ? rubric.competencies.map(({ id, name }) => ({ id, name })) : null;
    const known = new Set(competencies?.map((c) => c.id));
    return {
      jobId,
      ...plan,
      rounds: plan.rounds.map((r) => ({
        ...r,
        competencyIds: r.competencyIds && r.competencyIds.filter((id) => known.has(id)),
      })),
      competencies,
      // Admins and recruiters are never job-scoped, so on a job they can see they may change its rounds (the module
      // checks `interview.schedule` again on save); the default was authorised for admins by getRoundPlan itself.
      canEdit: ctx.role === 'admin' || ctx.role === 'recruiter',
    };
  });
  return result && result.value;
}
