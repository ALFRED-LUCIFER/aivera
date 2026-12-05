'use server';

import { InterviewError } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getInterviews } from '@/server/interviews';
import { inActiveWorkspace } from '@/server/workspace';
import { panelChangeSchema, type PanelChangeResult } from '../domain/interviews.ts';
import { queueInterviewerEmail } from './interviewerEmail.ts';

/**
 * A round's panel (AIV-P1-281): "Add interviewer" (their own interview at the round's time, emailed as any interviewer,
 * AIV-P2-091) or "Not taking part" (that interview cancelled, so the round completes on the others). The interviews
 * module authorises it (admins and recruiters on the job; anyone else gets the 403 page) and audits who, when and why.
 * Logs ids and error names only.
 */
export async function changePanel(input: unknown): Promise<PanelChangeResult> {
  const parsed = panelChangeSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'failed' };
  const { interviewId, interviewerUserId, reason } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace((ctx) =>
      interviewerUserId
        ? getInterviews().addInterviewer(ctx, interviewId, { interviewerUserId, reason }, (added) =>
            queueInterviewerEmail(ctx, added),
          )
        : getInterviews()
            .withdrawInterviewer(ctx, interviewId, reason)
            .then(() => null),
    );
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof InterviewError) {
      if (error.code === 'interview_not_found') notFound();
      if (error.code === 'already_on_panel') return { ok: false, error: 'onPanel' };
    }
    log.error(
      { area: 'interviews', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'panel change failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  log.info({ area: 'interviews', interviewId }, interviewerUserId ? 'interviewer added' : 'interviewer withdrawn');
  revalidatePath('/app', 'layout');
  return { ok: true };
}
