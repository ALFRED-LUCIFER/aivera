'use server';

import { createHash } from 'node:crypto';
import { DbQueryError } from '@credalent/db/client';
import { InterviewError } from '@credalent/interviews';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getIdentity } from '@/server/auth';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { getNotifications, senderFor } from '@/server/notifications';
import { getAudit } from '@/server/operator';
import { getCandidates } from '@/server/people';
import { getWorkspaces, workspaceAction } from '@/server/workspace';
import { firstNameOf } from '@/features/evidence-requests/domain/request.ts';
import {
  sendInvitationSchema,
  type InvitationError,
  type SendInvitationInput,
  type SendInvitationResult,
} from '../domain/invitation.ts';
import { toInterviewRows } from './loadInterviews.ts';

/**
 * The cause of a slot's invitation: a uuid (version 8) from the interview and its time, so the same slot always has
 * the same cause and `notifications.message_interview_invitation_key` queues it once.
 */
function slotId(interviewId: string, scheduledAt: Date): string {
  const h = createHash('sha256').update(`${interviewId}|${scheduledAt.toISOString()}`).digest('hex');
  const variant = ((Number.parseInt(h.charAt(16), 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Thrown inside the send's transaction, so a refusal writes nothing. */
class Refused extends Error {
  readonly outcome: InvitationError;
  constructor(outcome: InvitationError) {
    super(outcome);
    this.outcome = outcome;
  }
}

// Hiring owners and interviewers are refused before anything is read: an action with no job is refused for them.
const send = workspaceAction(
  'interview.schedule',
  async (ctx, { interviewId, scheduledAt }: SendInvitationInput): Promise<void> => {
    const email = getNotifications();
    // The preview is not offered where sending is off (OUTBOUND, AIV-P1-165).
    if (!email) throw new Refused('failed');
    const interview = await getInterviews().getInterview(ctx, interviewId);
    const job = interview && (await getJobs().getJob(ctx, interview.jobId));
    if (!interview || !job) throw new InterviewError('interview_not_found');
    await getWorkspaces().authorize(ctx, 'interview.schedule', { jobId: job.id, clientId: job.clientId });
    const at = interview.scheduledAt;
    // A scheduled interview whose time has passed reads `scorecard_due`; anything else, or another time, has moved on.
    if (
      !at ||
      at.getTime() !== new Date(scheduledAt).getTime() ||
      (interview.status !== 'scheduled' && interview.status !== 'scorecard_due')
    )
      throw new Refused('changed');
    if (at <= new Date()) throw new Refused('pastTime');
    const person = await getCandidates().getPerson(ctx, interview.candidateId);
    // shortcut: the first email on record, as an evidence request does; let the recruiter choose when a pilot
    // candidate has several.
    const to = person?.emails[0];
    if (!person || !to) throw new Refused('noEmail');
    const interviewer = await getIdentity().getUser(interview.interviewerUserId, ctx);
    const [row] = await toInterviewRows(ctx, [interview], new Date());
    if (!interviewer || !row) throw new Refused('failed');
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
      { action: 'interview.invitation_sent', subject: { type: 'interview', id: interview.id } },
    );
  },
  { input: sendInvitationSchema },
);

/**
 * "Send invitation" (AIV-P2-090), only from the person's confirm in the preview: queues the candidate's invitation for
 * the slot, replies to the recruiter, with the signed delete-data link, and audits it last. Admins and recruiters on the
 * job; anyone else gets the 403 page, another workspace's interview the 404 page. The slot's invitation already sent
 * (a repeat, a double click) sends nothing more and answers as sent. Logs ids and error names only.
 */
export async function sendInterviewInvitation(input: unknown): Promise<SendInvitationResult> {
  const parsed = sendInvitationSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'changed' };
  try {
    await send(parsed.data);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof Refused) return { ok: false, error: error.outcome };
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof InterviewError && error.code === 'interview_not_found') notFound();
    // This slot's invitation is already queued: the second send rolled back whole, its audit entry included.
    if (error instanceof DbQueryError && error.constraint === 'message_interview_invitation_key') return { ok: true };
    log.error(
      { area: 'interviews', 'error.type': error instanceof Error ? error.name : 'unknown' },
      'interview invitation failed',
    );
    return { ok: false, error: 'failed' };
  }
  log.info({ area: 'interviews', interviewId: parsed.data.interviewId }, 'interview invitation queued');
  return { ok: true };
}
