import { InterviewError } from '@credalent/interviews';
import type { WorkspaceContext } from '@credalent/workspaces';
import { getIdentity } from '@/server/auth';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { getNotifications, senderFor } from '@/server/notifications';
import { getAudit } from '@/server/operator';
import { getCandidates } from '@/server/people';
import { getWorkspaces } from '@/server/workspace';
import { firstNameOf } from '@/features/evidence-requests/domain/request.ts';
import type { InvitationError } from '../domain/invitation.ts';
import { toInterviewRows } from './loadInterviews.ts';
import { slotId } from './slot.ts';

// The candidate's interview invitation (AIV-P2-090), shared by the Schedule dialog's "Send invitation" and the
// assistant's send_interview_invitation (AIV-P1-248), so both check and send the same way. Server only: no 'use server',
// so neither function is a server action of its own.

/** Thrown inside the send's transaction, so a refusal writes nothing. `noTime`: the interview has no time yet. */
export class InvitationRefused extends Error {
  readonly outcome: InvitationError | 'noTime' | 'emailOff';
  constructor(outcome: InvitationRefused['outcome']) {
    super(outcome);
    this.outcome = outcome;
  }
}

/**
 * The interview's invitation as it would be sent now, checked as the send checks it: sending on (OUTBOUND, AIV-P1-165),
 * the interview and its job (`interview.schedule` on it, hiring owners and interviewers refused), a time still to come
 * (`scheduledAt`, when given, must be the stored one), and the candidate's first email on record. Writes nothing.
 */
export async function invitationFor(ctx: WorkspaceContext, interviewId: string, scheduledAt?: string) {
  const email = getNotifications();
  if (!email) throw new InvitationRefused('emailOff');
  const interview = await getInterviews().getInterview(ctx, interviewId);
  const job = interview && (await getJobs().getJob(ctx, interview.jobId));
  if (!interview || !job) throw new InterviewError('interview_not_found');
  await getWorkspaces().authorize(ctx, 'interview.schedule', { jobId: job.id, clientId: job.clientId });
  const at = interview.scheduledAt;
  if (!at && interview.status === 'to_schedule') throw new InvitationRefused('noTime');
  // A scheduled interview whose time has passed reads `scorecard_due`; anything else, or another time, has moved on.
  if (
    !at ||
    (scheduledAt !== undefined && at.getTime() !== new Date(scheduledAt).getTime()) ||
    (interview.status !== 'scheduled' && interview.status !== 'scorecard_due')
  )
    throw new InvitationRefused('changed');
  if (at <= new Date()) throw new InvitationRefused('pastTime');
  const person = await getCandidates().getPerson(ctx, interview.candidateId);
  // shortcut: the first email on record, as an evidence request does; let the recruiter choose when a pilot
  // candidate has several.
  const to = person?.emails[0];
  if (!person || !to) throw new InvitationRefused('noEmail');
  const interviewer = await getIdentity().getUser(interview.interviewerUserId, ctx);
  const [row] = await toInterviewRows(ctx, [interview], new Date());
  if (!interviewer || !row) throw new InvitationRefused('failed');
  return { email, interview, at, job, to, interviewer, row };
}

/**
 * Queues the candidate's invitation for the slot, replying to the member, with the signed delete-data link, and audits
 * it last; `connector` names the assistant it came through (`via: connector`). Only from a person's confirm of its
 * preview (AGENTS.md 1.5). This slot's invitation already queued fails on `message_interview_invitation_key`.
 */
export async function sendInvitation(
  ctx: WorkspaceContext,
  { interviewId, scheduledAt }: { interviewId: string; scheduledAt: string },
  connector?: { client: string; tool: string },
): Promise<void> {
  const { email, interview, at, job, to, interviewer, row } = await invitationFor(ctx, interviewId, scheduledAt);
  // SAFETY: queued only here, from the person's "Send invitation" in the preview (AGENTS.md 1.5); never on schedule.
  await email.notifications.queueEmail(
    { tx: ctx.tx, workspaceId: ctx.workspaceId },
    {
      template: 'interview-invitation',
      to,
      causedBy: slotId(interview.id, at),
      sender: await senderFor(ctx),
      data: {
        jobTitle: job.title,
        firstName: firstNameOf(row.candidate),
        round: interview.round,
        roundName: interview.roundName,
        interviewer: interviewer.displayName ?? interviewer.email,
        scheduledAt: at,
        competencies: row.competencies,
        deleteUrl: email.notifications.deleteUrl(ctx.workspaceId, interview.candidateId),
      },
    },
  );
  // The audit entry is the last statement before commit (AGENTS.md 3.6).
  await getAudit().record(
    { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
    {
      action: 'interview.invitation_sent',
      subject: { type: 'interview', id: interview.id },
      ...(connector && { after: { via: 'connector', client: connector.client, tool: connector.tool } }),
    },
  );
}
