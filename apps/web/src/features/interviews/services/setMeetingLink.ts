'use server';

import { InterviewError, meetingUrlSchema } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getInterviews } from '@/server/interviews';
import { inActiveWorkspace } from '@/server/workspace';
import { meetingLinkInput, type MeetingLinkResult } from '../domain/meetingLink.ts';

/**
 * Sets, changes or removes an interview's meeting link (AIV-P1-197). The interviews module authorises it (admins and
 * recruiters on the job) and audits it; an interviewer or hiring owner gets the 403 page. The link is never logged, and
 * a refusal never repeats it: only ids and error names are.
 */
export async function setMeetingLink(input: unknown): Promise<MeetingLinkResult> {
  const parsed = meetingLinkInput.safeParse(input);
  // A malformed link is the person's to fix; a malformed id is not.
  if (!parsed.success)
    return { ok: false, error: parsed.error.issues.some((i) => i.path[0] === 'url') ? 'refused' : 'failed' };
  const { interviewId, url } = parsed.data;
  if (url !== null && !meetingUrlSchema.safeParse(url).success) return { ok: false, error: 'refused' };
  try {
    const done = await inActiveWorkspace((ctx) => getInterviews().setMeetingLink(ctx, interviewId, url));
    if (!done) forbidden();
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof InterviewError) {
      if (error.code === 'interview_not_found') notFound();
      if (error.code === 'interview_ended') return { ok: false, error: 'ended' };
      if (error.code === 'status_move') return { ok: false, error: 'changed' };
    }
    log.error(
      { area: 'interviews', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'set meeting link failed',
    );
    return { ok: false, error: 'failed' };
  }
  log.info({ area: 'interviews', interviewId }, url === null ? 'meeting link removed' : 'meeting link set');
  revalidatePath('/app', 'layout');
  return { ok: true };
}
