import { DbQueryError } from '@credalent/db/client';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { chosenOrDecided, IntakeError } from '@credalent/intake';
import { InterviewError, meetingToolOf, meetingUrlSchema, type InterviewErrorCode } from '@credalent/interviews';
import { ForbiddenError, grantsCover, JOB_SCOPED_ROLES, type WorkspaceContext } from '@credalent/workspaces';
import type { z } from 'zod';
import { InvitationRefused, invitationFor, sendInvitation } from '@/features/interviews';
import { getIdentity } from '@/server/auth';
import { getIntake } from '@/server/intake';
import { getInterviews } from '@/server/interviews';
import { getJobs } from '@/server/jobs';
import { McpRefusal, mcpOrigin as origin, mcpTool, mcpWriteTool } from '@/server/mcp';
import { getAudit } from '@/server/operator';
import { getWorkspaces } from '@/server/workspace';
import {
  chooseForInterviewInput,
  chooseForInterviewOutput,
  chooseForInterviewResult,
  clashText,
  clockText,
  getInterviewLinksInput,
  getInterviewLinksOutput,
  getInterviewLinksResult,
  interviewLink,
  listInterviewsToScheduleInput,
  listInterviewsToScheduleOutput,
  listInterviewsToScheduleResult,
  meetingToolText,
  roundText,
  scheduleInterviewInput,
  scheduleInterviewOutput,
  scheduleInterviewResult,
  sendInterviewInvitationInput,
  sendInterviewInvitationOutput,
  sendInterviewInvitationResult,
  slotText,
  type LinkedStatus,
} from '../domain/interviews';

// The interview tools (AIV-P1-236, AIV-P1-237, AIV-P1-247, AIV-P1-248): every export here is one tool (entry-point
// architecture test). The only tool that moves a candidate is choose_for_interview, one candidate per call behind its
// confirmed preview; no tool rejects anyone, records a decision or submits a scorecard (AGENTS.md 1.5). Each write is
// the app's own contract call, audited with `via: connector`; reads that name candidates are audited
// `connector.tool_called` (ADR-021 point 5).

// shortcut: workspaces carry no time zone yet, so times are in the default (Gulf Standard Time), as on every page;
// read the workspace's once it has one.
const TZ = defaultTimeZone;
const translations = () => getTranslations(defaultLocale, defaultTimeZone);
type T = Awaited<ReturnType<typeof translations>>;

/** The stored job, read in the member's scope: an ungranted job reads as none and is refused. */
async function storedJob(ctx: WorkspaceContext, jobId: string) {
  const job = await getJobs().getJob(ctx, jobId);
  if (!job) throw new ForbiddenError();
  return { jobId: job.id, clientId: job.clientId };
}

/** The stored interview's job, never one from the input; an interview the member cannot see is refused. */
async function interviewJob(ctx: WorkspaceContext, interviewId: string) {
  const interview = await getInterviews().getInterview(ctx, interviewId);
  if (!interview) throw new ForbiddenError();
  return storedJob(ctx, interview.jobId);
}

/** A member by display name, never their email (ADR-021 point 1). */
async function memberName(t: T, ctx: WorkspaceContext, userId: string) {
  return (await getIdentity().getUser(userId, ctx))?.displayName ?? t('mcp.interviews.unnamed');
}

/** The job's applicants' display names, by application id. */
async function applicantNames(ctx: WorkspaceContext, jobId: string) {
  const applicants = await getIntake().listApplicationsForJob(ctx, jobId);
  return new Map(applicants.map((a) => [a.applicationId, a.displayName]));
}

const INTERVIEW_REFUSALS: Partial<Record<InterviewErrorCode, McpRefusal['key']>> = {
  time_in_past: 'mcp.interviews.pastTime',
  interviewer_not_on_job: 'mcp.interviews.notOnJob',
  not_schedulable: 'mcp.interviews.notSchedulable',
  status_move: 'mcp.interviews.notSchedulable',
  interviewer_has_draft: 'mcp.interviews.hasDraft',
  round_not_in_plan: 'mcp.choose.noRounds',
};

/** Runs `work`, turning the interviews module's refusals into their sentences. */
async function refusing<R>(work: () => Promise<R>): Promise<R> {
  try {
    return await work();
  } catch (error) {
    const key = error instanceof InterviewError && INTERVIEW_REFUSALS[error.code];
    if (key) throw new McpRefusal(key);
    throw error;
  }
}

/** A time and interviewer checked as scheduling checks them, writing nothing (`checkSchedule`), as a preview shows it. */
async function checkedSlot(
  t: T,
  ctx: WorkspaceContext,
  at: { interviewId: string } | { jobId: string },
  startsAt: string,
  interviewerId: string,
) {
  const scheduledAt = new Date(startsAt);
  const { clashAt } = await refusing(() =>
    getInterviews().checkSchedule(ctx, at, { scheduledAt, interviewerUserId: interviewerId }),
  );
  const interviewer = await memberName(t, ctx, interviewerId);
  return {
    scheduledAt,
    clashAt,
    when: slotText(scheduledAt, TZ),
    interviewer,
    clash: clashText(t, interviewer, clashAt, TZ),
  };
}

/** The clash a confirm met: nothing was written, and the sentence asks again. */
const clashRefusal = (interviewer: string, clashAt: Date) =>
  new McpRefusal('mcp.interviews.clash', { interviewer, at: clockText(clashAt, TZ) });

/** Records that the assistant made a change whose own contract call names no connector, as its last statement. */
const auditTool = (ctx: WorkspaceContext, interviewId: string, tool: string, client: string) =>
  getAudit().record(
    { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
    { action: 'connector.tool_called', subject: { type: 'interview', id: interviewId }, after: { tool, client } },
  );

/** The job's interviews waiting for a time, and the members who may be picked as interviewer (AIV-P1-236). */
export const listInterviewsToSchedule = mcpTool(
  'interview.schedule',
  async (ctx, { jobId }) => {
    const t = await translations();
    const names = await applicantNames(ctx, jobId);
    const waiting = (await getInterviews().listInterviews(ctx, 'ongoing')).filter(
      (i) => i.jobId === jobId && i.status === 'to_schedule',
    );
    // The interviewers on the job, by the module's own rule (`canInterview`): active admins and recruiters, and hiring
    // owners and interviewers the job (or its client) is granted to.
    const job = await storedJob(ctx, jobId);
    const grants = await getWorkspaces().listJobGrants(ctx);
    const members = (await getWorkspaces().listMembers(ctx)).filter(
      (m) =>
        m.status === 'active' &&
        (!JOB_SCOPED_ROLES.includes(m.role) ||
          grantsCover(
            grants.filter((g) => g.userId === m.userId),
            job,
          )),
    );
    const interviewers = await Promise.all(
      members.map(async (m) => ({ id: m.userId, name: await memberName(t, ctx, m.userId) })),
    );
    return listInterviewsToScheduleResult(
      t,
      waiting.map((i) => ({
        id: i.id,
        candidate: names.get(i.applicationId) ?? t('mcp.unnamed'),
        round: roundText(t, i.round, i.roundName),
      })),
      interviewers.toSorted((a, b) => a.name.localeCompare(b.name)),
    );
  },
  {
    name: 'list_interviews_to_schedule',
    input: listInterviewsToScheduleInput,
    output: listInterviewsToScheduleOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    resource: (ctx, { jobId }) => storedJob(ctx, jobId),
    audit: ({ jobId }, { interviews }) => ({
      subject: { type: 'job', id: jobId },
      after: { count: interviews.length },
    }),
  },
);

type ScheduleArgs = z.output<typeof scheduleInterviewInput>;

/** The schedule as its preview shows it, every check run and nothing written. */
async function shownSchedule(ctx: WorkspaceContext, input: ScheduleArgs) {
  const t = await translations();
  // The link is never echoed: a refusal names the rule only (AIV-P1-197).
  if (input.meetingUrl !== undefined && !meetingUrlSchema.safeParse(input.meetingUrl).success)
    throw new McpRefusal('mcp.interviews.meetingLink');
  const interview = await getInterviews().getInterview(ctx, input.interviewId);
  if (!interview) throw new ForbiddenError();
  const slot = await checkedSlot(t, ctx, { interviewId: interview.id }, input.startsAt, input.interviewerId);
  const shown = {
    candidate: (await applicantNames(ctx, interview.jobId)).get(interview.applicationId) ?? t('mcp.unnamed'),
    round: roundText(t, interview.round, interview.roundName),
    when: slot.when,
    interviewer: slot.interviewer,
    meetingTool: input.meetingUrl ? meetingToolText(t, meetingToolOf(input.meetingUrl)) : null,
    clash: slot.clash,
  };
  return { t, slot, shown };
}

/**
 * Sets the time, interviewer and meeting link of an interview already chosen (AIV-P1-236, `interview.schedule` on its
 * stored job) after a preview with the clash check. Creates no interview, changes no stage and contacts nobody: the
 * invitation has its own preview. The confirmation is bound to the clash the preview showed, so `keepClash` keeps only
 * a clash the person saw.
 */
export const scheduleInterview = mcpWriteTool(
  'interview.schedule',
  {
    preview: async (ctx, input) => {
      const { t, shown } = await shownSchedule(ctx, input);
      return scheduleInterviewResult(t, shown);
    },
    apply: async (ctx, input, client) => {
      const { t, slot, shown } = await shownSchedule(ctx, input);
      const result = await refusing(() =>
        getInterviews().scheduleInterview(ctx, {
          interviewId: input.interviewId,
          scheduledAt: slot.scheduledAt,
          interviewerUserId: input.interviewerId,
          keepClash: !!input.keepClash && !!slot.clashAt,
          ...(input.meetingUrl && { meetingUrl: input.meetingUrl }),
        }),
      );
      if (result.status === 'clash') throw clashRefusal(slot.interviewer, result.clashAt);
      await auditTool(ctx, input.interviewId, 'schedule_interview', client);
      return scheduleInterviewResult(t, shown, interviewLink(origin(), input.interviewId));
    },
  },
  {
    name: 'schedule_interview',
    input: scheduleInterviewInput,
    output: scheduleInterviewOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    resource: (ctx, { interviewId }) => interviewJob(ctx, interviewId),
    // SAFETY: bound to the clash the preview showed: one that appears or goes after it makes the confirm stale.
    confirms: async (input, ctx) => ({
      ...input,
      clashAt: (await shownSchedule(ctx, input)).slot.clashAt?.toISOString() ?? null,
    }),
  },
);

/**
 * Each interview of the job the member may see (an interviewer, their own), with its status, time and the scorecard's
 * link; and, for everyone but interviewers, the decision pack's link (AIV-P1-237). The score and the decision are made
 * on those pages, by a person; no rating, note, transcript or decision is returned.
 */
export const getInterviewLinks = mcpTool(
  'interview.view',
  async (ctx, { jobId }) => {
    const t = await translations();
    const names = await applicantNames(ctx, jobId);
    const listed = [
      ...(await getInterviews().listInterviews(ctx, 'ongoing')),
      ...(await getInterviews().listInterviews(ctx, 'completed')),
    ].filter((i): i is typeof i & { status: LinkedStatus } => i.jobId === jobId && i.status !== 'cancelled');
    return getInterviewLinksResult(
      t,
      origin(),
      listed.map((i) => ({
        id: i.id,
        candidate: names.get(i.applicationId) ?? t('mcp.unnamed'),
        round: roundText(t, i.round, i.roundName),
        status: i.status,
        when: i.scheduledAt && slotText(i.scheduledAt, TZ),
      })),
      ctx.role === 'interviewer' ? null : `${origin()}/app/jobs/${jobId}/pack`,
    );
  },
  {
    name: 'get_interview_links',
    input: getInterviewLinksInput,
    output: getInterviewLinksOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    resource: (ctx, { jobId }) => storedJob(ctx, jobId),
    audit: ({ jobId }, { interviews }) => ({
      subject: { type: 'job', id: jobId },
      after: { count: interviews.length },
    }),
  },
);

type ChooseArgs = z.output<typeof chooseForInterviewInput>;

/** The choice as its preview shows it: one applicant of this job, not chosen yet, with a reason, every check run. */
async function shownChoice(ctx: WorkspaceContext, input: ChooseArgs) {
  const t = await translations();
  const applicant = (await getIntake().listApplicationsForJob(ctx, input.jobId)).find(
    (a) => a.personId === input.candidateId,
  );
  if (!applicant) throw new McpRefusal('mcp.notOnJob');
  const candidate = applicant.displayName ?? t('mcp.unnamed');
  const reason = input.reason.trim();
  if (!reason) throw new McpRefusal('mcp.choose.reasonRequired');
  if (!(await getJobs().listRubricVersions(ctx, input.jobId))?.some((v) => v.status === 'approved'))
    throw new McpRefusal('mcp.choose.rubric', { link: `${origin()}/app/jobs/${input.jobId}/rubric` });
  if (applicant.stage === 'interview') throw new McpRefusal('mcp.choose.already', { candidate });
  // A hiring owner's recorded decision (Round 2 shortlist, not advanced) is never reversed by a new choice (AIV-P2-012).
  if (chosenOrDecided(applicant.stage)) throw new McpRefusal('mcp.choose.decided', { candidate });
  const first = (await getInterviews().getRoundPlan(ctx, input.jobId))?.rounds[0];
  if (!first) throw new McpRefusal('mcp.choose.noRounds');
  const slot = input.startsAt
    ? await checkedSlot(t, ctx, { jobId: input.jobId }, input.startsAt, input.interviewerId ?? ctx.userId)
    : null;
  return { t, applicant, candidate, reason, round: roundText(t, 1, first.name), slot };
}

const INTAKE_REFUSALS: Record<string, McpRefusal['key']> = {
  reason_required: 'mcp.choose.reasonRequired',
  not_on_job: 'mcp.notOnJob',
};

/**
 * Chooses one candidate for interview after a preview a person confirms (AIV-P1-247, `interview.schedule`: admins and
 * recruiters on the job), through the ranking's own `chooseForInterview`: stage `interview` and the plan's first round,
 * "Not scheduled yet", audited `application.stage_changed` with the reason and `via: connector`, last. With a time, the
 * interview is also scheduled in the same transaction; a clash then rolls the whole choice back. Nobody else changes,
 * nobody is contacted, and nobody is rejected (AGENTS.md 1.5).
 */
export const chooseForInterview = mcpWriteTool(
  'interview.schedule',
  {
    preview: async (ctx, input) => {
      const { t, candidate, reason, round, slot } = await shownChoice(ctx, input);
      return chooseForInterviewResult(t, {
        candidate,
        round,
        reason,
        slot: slot && { ...slot, candidate, round, meetingTool: null },
      });
    },
    apply: async (ctx, input, client) => {
      const { t, applicant, candidate, reason, round, slot } = await shownChoice(ctx, input);
      const interviewerUserId = input.interviewerId ?? ctx.userId;
      let result;
      try {
        // SAFETY: exactly one application: this candidate's on this job; nobody else's stage can change.
        result = await getIntake().chooseForInterview(
          ctx,
          { jobId: input.jobId, applicationIds: [applicant.applicationId], reason },
          {
            connector: { client, tool: 'choose_for_interview' },
            ...(slot && {
              alongside: async ([chosen]) => {
                if (!chosen) return;
                const scheduled = await refusing(() =>
                  getInterviews().scheduleInterview(ctx, {
                    interviewId: chosen.interviewId,
                    scheduledAt: slot.scheduledAt,
                    interviewerUserId,
                    keepClash: !!input.keepClash && !!slot.clashAt,
                  }),
                );
                if (scheduled.status === 'clash') throw clashRefusal(slot.interviewer, scheduled.clashAt);
              },
            }),
          },
        );
      } catch (error) {
        const key = error instanceof IntakeError && INTAKE_REFUSALS[error.code];
        if (key) throw new McpRefusal(key);
        throw error;
      }
      const [chosen] = result.chosen;
      // Chosen by someone else meanwhile: skipped, nothing written.
      if (!chosen) throw new McpRefusal('mcp.choose.already', { candidate });
      return chooseForInterviewResult(
        t,
        { candidate, round, reason, slot: slot && { ...slot, candidate, round, meetingTool: null } },
        interviewLink(origin(), chosen.interviewId),
      );
    },
  },
  {
    name: 'choose_for_interview',
    input: chooseForInterviewInput,
    output: chooseForInterviewOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    resource: (ctx, { jobId }) => storedJob(ctx, jobId),
    // SAFETY: with a time, bound to the clash the preview showed, as schedule_interview is.
    confirms: async (input, ctx) =>
      input.startsAt
        ? { ...input, clashAt: (await shownChoice(ctx, input)).slot?.clashAt?.toISOString() ?? null }
        : input,
  },
);

const INVITATION_REFUSALS = {
  noTime: 'mcp.invitation.noTime',
  pastTime: 'mcp.invitation.pastTime',
  noEmail: 'mcp.invitation.noEmail',
  changed: 'mcp.invitation.changed',
  failed: 'mcp.failed',
} as const;

/** The invitation as its preview shows it, checked as the send checks it; never the address or the meeting link. */
async function shownInvitation(ctx: WorkspaceContext, interviewId: string) {
  const t = await translations();
  try {
    const { interview, at, interviewer, row } = await invitationFor(ctx, interviewId);
    const slot = {
      candidate: row.candidate ?? t('mcp.unnamed'),
      round: roundText(t, interview.round, interview.roundName),
      when: slotText(at, TZ),
      interviewer: interviewer.displayName ?? t('mcp.interviews.unnamed'),
      meetingTool: meetingToolText(t, interview.meetingTool),
    };
    return { t, at, slot };
  } catch (error) {
    if (!(error instanceof InvitationRefused)) throw error;
    if (error.outcome === 'emailOff')
      throw new McpRefusal('mcp.invitation.emailOff', { link: interviewLink(origin(), interviewId) });
    throw new McpRefusal(INVITATION_REFUSALS[error.outcome]);
  }
}

/**
 * Sends the candidate's invitation for a scheduled interview after a preview (AIV-P1-248, `interview.schedule` on its
 * stored job), through the Schedule dialog's own send: one email per slot, from the member, with the delete-data link,
 * audited `interview.invitation_sent` with `via: connector`, last. The confirmation is bound to the slot's time, so an
 * interview moved after the preview sends nothing. With sending off there is no preview to confirm.
 */
export const sendInterviewInvitation = mcpWriteTool(
  'interview.schedule',
  {
    preview: async (ctx, { interviewId }) => {
      const { t, slot } = await shownInvitation(ctx, interviewId);
      return sendInterviewInvitationResult(t, slot);
    },
    apply: async (ctx, { interviewId }, client) => {
      const { t, at, slot } = await shownInvitation(ctx, interviewId);
      try {
        await sendInvitation(
          ctx,
          { interviewId, scheduledAt: at.toISOString() },
          { client, tool: 'send_interview_invitation' },
        );
      } catch (error) {
        // This slot's invitation is already queued: the transaction rolls back whole, so nothing more is sent.
        if (error instanceof DbQueryError && error.constraint === 'message_interview_invitation_key')
          throw new McpRefusal('mcp.invitation.alreadySent');
        throw error;
      }
      return sendInterviewInvitationResult(t, slot, true);
    },
  },
  {
    name: 'send_interview_invitation',
    input: sendInterviewInvitationInput,
    output: sendInterviewInvitationOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    resource: (ctx, { interviewId }) => interviewJob(ctx, interviewId),
    confirmLine: 'mcp.confirm.nothingSent',
    // SAFETY: bound to the slot's time: an interview moved after the preview makes the confirm stale.
    confirms: async (input, ctx) => ({
      ...input,
      scheduledAt: (await getInterviews().getInterview(ctx, input.interviewId))?.scheduledAt?.toISOString() ?? null,
    }),
  },
);
