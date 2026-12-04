'use server';

import { JobError } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getJobs } from '@/server/jobs';
import { inActiveWorkspace } from '@/server/workspace';
import { deadlineOf, editDetailsSchema, type EditDetailsResult } from '../domain/editDetails.ts';

/**
 * Saves a job's title, description, location and next deadline (AIV-P2-018) from its header (AIV-P1-207): admins and recruiters on the job
 * (`job.edit_details`); anyone else gets the 403 page, a job outside the workspace the 404. The rubric never changes.
 */
export async function editJobDetails(input: unknown): Promise<EditDetailsResult> {
  const parsed = editDetailsSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'invalid' };
  const { jobId, deadlineOn, deadlineKind, ...details } = parsed.data;
  const nextDeadline = deadlineOf({ deadlineOn, deadlineKind });
  let result;
  try {
    result = await inActiveWorkspace((ctx) =>
      getJobs().updateJobDetails(ctx, jobId, { ...details, ...(nextDeadline !== undefined && { nextDeadline }) }),
    );
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof JobError && error.code === 'not_found') notFound();
    log.error(
      { area: 'job-header', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'job details update failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  revalidatePath(`/app/jobs/${jobId}`, 'layout');
  revalidatePath('/app/jobs');
  revalidatePath('/app');
  return { ok: true };
}
