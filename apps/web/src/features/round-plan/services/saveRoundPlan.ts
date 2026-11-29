'use server';

import { InterviewError, roundPlanSchema } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { revalidatePath } from 'next/cache';
import { notFound, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { getInterviews } from '@/server/interviews';
import { inActiveWorkspace } from '@/server/workspace';
import type { SaveOutcome } from '../domain/roundPlan.ts';

/**
 * Saves a job's interview rounds, or with `jobId` null the workspace default (AIV-P2-096), validated with the
 * contract's own schema here and again in the interviews module, which authorises the member: admins and recruiters
 * on the job, admins for the default; anyone else gets the 403 page (`inActiveWorkspace`). It changes no interview,
 * score or stage and contacts nobody. Logs the opaque job id only.
 */
export async function saveRoundPlan(jobId: unknown, rounds: unknown): Promise<SaveOutcome> {
  const id = z.uuid().nullable().safeParse(jobId);
  const plan = roundPlanSchema.safeParse(rounds);
  if (!id.success || !plan.success) return 'invalid';
  try {
    const result = await inActiveWorkspace((ctx) => getInterviews().saveRoundPlan(ctx, id.data, plan.data));
    // No workspace: nothing to save into.
    if (!result) return 'invalid';
    log.info({ area: 'interviews', jobId: id.data }, 'round plan saved');
    revalidatePath('/app', 'layout');
    return 'saved';
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof InterviewError) {
      if (error.code === 'round_in_use' || error.code === 'competency_not_in_rubric') return error.code;
      // Another workspace's job, or one the member is not granted: nothing says it exists.
      if (error.code === 'job_not_found') notFound();
    }
    throw error;
  }
}
