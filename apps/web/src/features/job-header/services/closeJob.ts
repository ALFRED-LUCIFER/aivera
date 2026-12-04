'use server';

import { JobError } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { closeJobSchema, type CloseJobResult } from '../domain/closeJob.ts';

/**
 * Closes or reopens a job from its header (AIV-P1-206): admins and recruiters on the job (`job.change_stage`); anyone
 * else gets the 403 page, a job outside the workspace the 404. The reason is the audit note. Nobody is contacted.
 */
export async function closeJob(input: unknown): Promise<CloseJobResult> {
  const parsed = closeJobSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { jobId, reopen, reason } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace((ctx) =>
      reopen ? getJobs().reopenJob(ctx, jobId, reason) : getJobs().closeJob(ctx, jobId, reason),
    );
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof JobError && error.code === 'not_found') notFound();
    log.error(
      { area: 'job-header', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'job close or reopen failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  revalidatePath(`/app/jobs/${jobId}`, 'layout');
  revalidatePath('/app/jobs');
  return { ok: true };
}
