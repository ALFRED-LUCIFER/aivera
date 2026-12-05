'use server';

import { InterviewError, meetingUrlSchema } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getInterviews } from '@/server/interviews';
import { inActiveWorkspace } from '@/server/workspace';
import { scheduleSchema, type ScheduleResult } from '../domain/schedule.ts';
import { queueInterviewerEmail } from './interviewerEmail.ts';

/**
 * Gives an interview its time and interviewer (AIV-P2-007). The interviews module authorises it (admins and
 * recruiters on the job), refuses a past time and warns of the interviewer's clash; a hiring owner or interviewer gets
 * the 403 page. The interviewer is emailed the scorecard link and a calendar file in the same transaction (AIV-P2-091);
 * the candidate is contacted only by the invitation's own confirmed send (AIV-P2-090). Logs ids and error names only.
 */
export async function scheduleInterview(input: unknown): Promise<ScheduleResult> {
  const parsed = scheduleSchema.safeParse(input);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    return {
      ok: false,
      error: field === 'interviewerUserId' ? 'noInterviewer' : field === 'meetingUrl' ? 'linkRefused' : 'pastTime',
    };
  }
  // The link is never logged or repeated: a refusal names the field only (AIV-P1-197).
  if (parsed.data.meetingUrl && !meetingUrlSchema.safeParse(parsed.data.meetingUrl).success)
    return { ok: false, error: 'linkRefused' };
  const { scheduledAt, ...rest } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace(async (ctx) => {
      // Each interviewer's email and calendar file, the panel's too (AIV-P1-281), in the same transaction before its
      // audit (AIV-P2-091); a clash never reaches it.
      return getInterviews().scheduleInterview(ctx, { ...rest, scheduledAt: new Date(scheduledAt) }, async (ids) => {
        for (const id of ids) await queueInterviewerEmail(ctx, id);
      });
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof InterviewError) {
      if (error.code === 'interview_not_found') notFound();
      if (error.code === 'time_in_past') return { ok: false, error: 'pastTime' };
      if (error.code === 'interviewer_not_on_job') return { ok: false, error: 'notOnJob' };
      if (error.code === 'interviewer_has_draft') return { ok: false, error: 'hasDraft' };
      if (error.code === 'already_on_panel') return { ok: false, error: 'onPanel' };
      // Scheduled, started or changed by someone else meanwhile: retrying cannot help, and nothing failed.
      if (error.code === 'not_schedulable' || error.code === 'status_move') {
        log.info({ area: 'interviews', 'error.code': error.code }, 'schedule refused');
        return { ok: false, error: 'changed' };
      }
    }
    log.error(
      { area: 'interviews', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'schedule interview failed',
    );
    return { ok: false, error: 'failed' };
  }
  if (!result) forbidden();
  if (result.value.status === 'clash')
    return { ok: false, error: 'clash', clashAt: result.value.clashAt.toISOString() };
  log.info({ area: 'interviews', interviewId: parsed.data.interviewId }, 'interview scheduled');
  // The Interviews page, its sidebar count and the candidates' round labels read the new time.
  revalidatePath('/app', 'layout');
  return { ok: true };
}
