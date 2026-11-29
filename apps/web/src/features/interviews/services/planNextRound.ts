'use server';

import { InterviewError } from '@credalent/interviews';
import type { PlanNextOutcome } from '../domain/interviews.ts';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { getInterviews } from '@/server/interviews';
import { inActiveWorkspace } from '@/server/workspace';

/**
 * "Plan the next round" (AIV-P2-096): the round after a completed interview on its job's plan, for the same candidate,
 * with no time yet; the Schedule dialog gives it a time and interviewer. The interviews module authorises it (admins
 * and recruiters on the job) and plans it once; a second click finds it planned and changes nothing. It contacts nobody
 * and changes no stage (AGENTS.md 1.5). A refusal comes back as what the list says. Logs opaque ids only.
 */
export async function planNextRound(interviewId: unknown): Promise<PlanNextOutcome> {
  const id = z.uuid().safeParse(interviewId);
  if (!id.success) notFound();
  try {
    const result = await inActiveWorkspace((ctx) => getInterviews().planNextRound(ctx, id.data));
    if (!result) forbidden();
    log.info({ area: 'interviews', interviewId: id.data, planned: result.value.interviewId }, 'next round planned');
    revalidatePath('/app', 'layout');
    return 'planned';
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof InterviewError && error.code === 'interview_not_found') notFound();
    if (!(error instanceof InterviewError)) throw error;
    revalidatePath('/app', 'layout');
    return error.code === 'next_round_planned' ||
      error.code === 'round_not_in_plan' ||
      error.code === 'rubric_not_approved'
      ? error.code
      : 'refused';
  }
}
