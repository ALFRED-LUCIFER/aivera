import { ForbiddenError, type Action, type JobResource, type WorkspaceContext } from '@credalent/workspaces';
import { getInterviews } from '@/server/interviews';
import { getApprovedRubricReads, getJobs } from '@/server/jobs';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import type { RoundPlanData } from '../domain/roundPlan.ts';

/** The module's own rule for an action, so the editor cannot drift from it. */
const allows = (ctx: WorkspaceContext, action: Action, job?: JobResource) =>
  getWorkspaces()
    .authorize(ctx, action, job)
    .then(
      () => true,
      (error: unknown) => {
        if (error instanceof ForbiddenError) return false;
        throw error;
      },
    );

/**
 * A job's interview rounds (AIV-P2-096), or with `jobId` null the workspace default, read through the interviews
 * contract's `getRoundPlan`, which authorises the member: null for a job they cannot see (or no workspace). The rubric
 * read is unauthorised and runs only after it. Only admins and recruiters on the job may change it (`canEdit`); the
 * module checks again on save.
 */
export async function loadRoundPlan(jobId: string | null): Promise<RoundPlanData | null> {
  const result = await inActiveWorkspace(async (ctx) => {
    const plan = await getInterviews().getRoundPlan(ctx, jobId);
    if (!plan) return null;
    if (jobId === null) return { jobId, ...plan, competencies: null, canEdit: true };
    const job = await getJobs().getJob(ctx, jobId);
    const rubric = await getApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId);
    return {
      jobId,
      ...plan,
      competencies: rubric?.competencies.map(({ id, name }) => ({ id, name })) ?? null,
      canEdit: !!job && (await allows(ctx, 'interview.schedule', { jobId, clientId: job.clientId })),
    };
  });
  return result && result.value;
}
