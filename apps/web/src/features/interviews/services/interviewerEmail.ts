import type { WorkspaceContext } from '@credalent/workspaces';
import { getIdentity } from '@/server/auth';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { getNotifications, senderFor } from '@/server/notifications';
import { slotId } from './slot.ts';

/**
 * "Round 2 interview: Senior AI Engineer, 3 Dec 2026, 11:00 Gulf time" to the interviewer, with the scorecard link and
 * `interview.ics` (AIV-P2-091), queued in the schedule's own transaction, so a rolled-back schedule sends nothing. From
 * the recruiter who confirmed the time; replies go to them. It names the job, round and time only, never the candidate.
 * Nothing is queued where sending is off (OUTBOUND, AIV-P1-165).
 */
export async function queueInterviewerEmail(ctx: WorkspaceContext, interviewId: string): Promise<void> {
  const email = getNotifications();
  if (!email) return;
  const interview = await getInterviews().getInterview(ctx, interviewId);
  const job = interview && (await getJobs().getJob(ctx, interview.jobId));
  const at = interview?.scheduledAt;
  if (!interview || !job || !at) throw new Error('the scheduled interview was not found');
  const interviewer = await getIdentity().getUser(interview.interviewerUserId, ctx);
  if (!interviewer) throw new Error('interviewer not found');
  await email.notifications.queueEmail(
    { tx: ctx.tx, workspaceId: ctx.workspaceId },
    {
      template: 'interview-scheduled',
      to: interviewer.email,
      causedBy: slotId(interview.id, at),
      sender: await senderFor(ctx),
      data: {
        interviewId: interview.id,
        jobTitle: job.title,
        round: interview.round,
        roundName: interview.roundName,
        scheduledAt: at,
        bookedAt: new Date(),
        link: `${email.origin}/app/interviews/${interview.id}`,
        // shortcut: always 0, as only an interview with no time is scheduled (`not_schedulable`); the ticket that moves
        // a scheduled interview passes how many times it was scheduled before, so calendars update the same event.
        sequence: 0,
      },
    },
  );
}
