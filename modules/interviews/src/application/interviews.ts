import type { Tx } from '@credalent/db';
import {
  ForbiddenError,
  JOB_SCOPED_ROLES,
  type Action,
  type JobResource,
  type WorkspaceContext,
} from '@credalent/workspaces';
import { z } from 'zod';
import {
  canMove,
  clashingAt,
  effectiveStatus,
  InterviewError,
  ONGOING,
  PANEL_MAX,
  type Interview,
  type InterviewStatus,
  type InterviewView,
} from '../domain/interview.ts';
import { meetingToolOf, meetingUrlSchema, type MeetingTool } from '../domain/meetingLink.ts';
import { BUILT_IN_PLAN, MAX_ROUNDS, roundCompetencies, roundPlanSchema, type RoundPlan } from '../domain/roundPlan.ts';
import { scorecardDraftSchema, type ScorecardDraft } from '../domain/scorecard.ts';

/** The store over one workspace-scoped transaction. Every method filters by `workspaceId`. */
export type InterviewStore = {
  insert(interview: Interview): Promise<void>;
  find(workspaceId: string, interviewId: string): Promise<Interview | null>;
  /** Moves the stored status only while it is still `from`, so two concurrent moves cannot both apply. */
  moveStatus(workspaceId: string, interviewId: string, from: InterviewStatus, to: InterviewStatus): Promise<boolean>;
  /**
   * Sets the time and interviewer while the stored status is still `from` (so a concurrent start or cancel wins), and
   * makes it `scheduled`.
   */
  schedule(
    workspaceId: string,
    interviewId: string,
    from: InterviewStatus,
    scheduledAt: Date,
    interviewerUserId: string,
  ): Promise<boolean>;
  /** Sets or clears the meeting link while the stored status is still `from` (an end meanwhile wins). */
  setMeetingUrl(workspaceId: string, interviewId: string, from: InterviewStatus, url: string | null): Promise<boolean>;
  /** Interviews with a stored status in `statuses`, soonest first and those with no time last; one interviewer's if given. */
  list(workspaceId: string, statuses: readonly InterviewStatus[], interviewerUserId?: string): Promise<Interview[]>;
  findDraft(workspaceId: string, interviewId: string): Promise<ScorecardDraft | null>;
  /** Stores the interview's one draft, replacing an earlier one. */
  saveDraft(
    row: ScorecardDraft & { workspaceId: string; interviewId: string; updatedBy: string; updatedAt: Date },
  ): Promise<void>;
  /** The job's stored round plan, or with `jobId` null the workspace default; null when none is stored. */
  findPlan(workspaceId: string, jobId: string | null): Promise<RoundPlan | null>;
  /** Stores the job's plan, or the workspace default, replacing an earlier one. */
  savePlan(row: {
    id: string;
    workspaceId: string;
    jobId: string | null;
    rounds: RoundPlan;
    updatedBy: string;
    updatedAt: Date;
  }): Promise<void>;
  /** Every interview of one application, any status. */
  forApplication(workspaceId: string, applicationId: string): Promise<Interview[]>;
  /**
   * The highest round any interview of the job is in, or with `jobId` null any interview of a job with no plan of its
   * own (those run on the default); 0 with none.
   */
  highestRound(workspaceId: string, jobId: string | null): Promise<number>;
  /** Deletes every interview of the workspace, and with each its scorecard draft. */
  deleteAll(workspaceId: string): Promise<void>;
};

export type Ports = {
  storeFor(tx: Tx): InterviewStore;
  /** Writes `InterviewScheduled.v1` to the outbox in `tx`, so it commits only with the interview (AIV-P0-014). */
  publishInterviewScheduled(tx: Tx, interview: Interview): Promise<void>;
  authorize(ctx: WorkspaceContext, action: Action, resource?: JobResource): Promise<void>;
  /** The job and its client, or null when the context cannot see it (the jobs contract's `getJob`, under RLS). */
  jobResource(ctx: WorkspaceContext, jobId: string): Promise<JobResource | null>;
  /** The application's person and job, or null (intake's unauthorised read: called before authorising its job). */
  findApplication(
    tx: Tx,
    workspaceId: string,
    applicationId: string,
  ): Promise<{ personId: string; jobId: string } | null>;
  /** The job's approved rubric version and its competency ids, or null (the jobs module's unauthorised read). */
  approvedRubric(
    tx: Tx,
    workspaceId: string,
    jobId: string,
  ): Promise<{ id: string; competencies: { id: string }[] } | null>;
  /** Whether `userId` is an active member who can see the job: admin or recruiter, or granted the job or its client. */
  canInterview(ctx: WorkspaceContext, userId: string, job: JobResource): Promise<boolean>;
  isSyntheticWorkspace(ctx: WorkspaceContext): Promise<boolean>;
  /**
   * The competencies a candidate's evidence leaves open on the job (the assessment's `interviewGaps`), for a round
   * whose plan names none. Undefined in an app that does not wire it: such a round then cannot be planned there.
   */
  interviewGaps?(ctx: WorkspaceContext, candidateId: string, jobId: string): Promise<string[]>;
  /**
   * Appends the meeting link's audit entry (the audit contract's `record`) in the caller's transaction, as its last
   * statement: the tool's name, never the link (AIV-P1-197). Undefined in an app that does not wire it: such an app
   * cannot set a link.
   */
  auditMeetingLink?(
    ctx: WorkspaceContext,
    entry: { interviewId: string; set: boolean; tool: MeetingTool | null },
  ): Promise<void>;
  /**
   * Appends a panel change's audit entry in the caller's transaction (AIV-P1-281): the interview of the interviewer
   * added to or withdrawn from a round, their user id (opaque) and the reason. Undefined in an app that does not wire it:
   * such an app cannot change a panel.
   */
  auditPanel?(
    ctx: WorkspaceContext,
    entry: { interviewId: string; interviewerUserId: string; added: boolean; note: string | null },
  ): Promise<void>;
  newId(): string;
  now(): Date;
};

const panelReasonSchema = z.string().trim().min(1).max(500);

/** Validated in the use case, whatever the caller (a server action, intake's choose-for-interview) checked (AGENTS.md 3.7). */
export const createInterviewInputSchema = z.strictObject({
  applicationId: z.uuid(),
  /** The round's number on the job's plan (AIV-P2-095). */
  round: z.int().min(1).max(MAX_ROUNDS),
  interviewerUserId: z.uuid(),
  /** Omitted or null: the interview has no time yet (`to_schedule`). */
  scheduledAt: z.date().nullable().optional(),
  /** Omitted: the round's competencies on the plan, or the candidate's evidence gaps when the plan names none. */
  competencyIds: z.array(z.uuid()).max(50).optional(),
});
export type CreateInterviewInput = z.input<typeof createInterviewInputSchema>;

export const scheduleInterviewInputSchema = z.strictObject({
  interviewId: z.uuid(),
  scheduledAt: z.date(),
  interviewerUserId: z.uuid(),
  /**
   * The round's other interviewers (AIV-P1-281): each gets an interview of their own at the same time, so each submits
   * their own scorecard.
   */
  panel: z.array(z.uuid()).max(PANEL_MAX).default([]),
  /** The person saw the clash warning and chose to keep the time (AIV-P2-007 "can still choose to keep it"). */
  keepClash: z.boolean().default(false),
  /** The call's link, saved with the time (AIV-P1-197); omitted or null leaves the interview without one. */
  meetingUrl: meetingUrlSchema.nullable().optional(),
});

/** A time and interviewer to check before scheduling, writing nothing (AIV-P1-236). */
const scheduleSlotSchema = scheduleInterviewInputSchema.pick({ scheduledAt: true, interviewerUserId: true });
export type ScheduleSlot = z.input<typeof scheduleSlotSchema>;

/** A meeting link to store, or null to remove it (AIV-P1-197). */
const meetingLinkSchema = meetingUrlSchema.nullable();
export type ScheduleInterviewInput = z.input<typeof scheduleInterviewInputSchema>;

/** Scheduled, or not yet: the interviewer already has an interview at `clashAt`, and nothing was written. */
export type ScheduleResult = { status: 'scheduled' } | { status: 'clash'; clashAt: Date };

export type InterviewFilter = 'ongoing' | 'completed';

/** A job's plan or the workspace default, and where it comes from: its own row, the workspace default or built in. */
type PlanSource = { rounds: RoundPlan; source: 'job' | 'workspace' | 'built_in' };

/**
 * A job's plan or the workspace default, where it comes from, and how many of its first rounds already have
 * interviews (AIV-P2-096): those rounds' places are what held interviews are numbered by, so the editor keeps them.
 */
export type RoundPlanView = PlanSource & { roundsInUse: number };

/** An interview with its scorecard draft, for a member who may see the interview. */
export type Scorecard = {
  interview: InterviewView;
  /** Whether this member may change the draft now: its interviewer or an admin, while the interview is open. */
  canEdit: boolean;
  /** Null when nothing is saved yet, and always for a member who is neither its interviewer nor an admin. */
  draft: ScorecardDraft | null;
};

// Interviewers see and run only their own interviews ("see the candidates you interview"); hiring owners see their jobs'.
const ownOnly = (ctx: WorkspaceContext) => ctx.role === 'interviewer';

// SAFETY: a draft is its interviewer's unsubmitted word about a candidate: only they, or a workspace admin, hold it.
export const holdsScorecard = (ctx: WorkspaceContext, interview: Interview) =>
  ctx.role === 'admin' || interview.interviewerUserId === ctx.userId;

/**
 * The stored interview for the person who holds its scorecard (`holdsScorecard`), on a job they can reach, authorised
 * `scorecard.submit`; throws for anyone else, reading nothing more. Saving a draft and previewing its ratings
 * (AIV-P2-005) share it. With `recruiters`, a recruiter on the job too: recruiters look after an interview's meeting
 * summary for its interviewer (owner decision, 30 Nov 2026, AIV-P2-106), never its scorecard.
 */
export async function scorecardHolder(
  ports: Pick<Ports, 'storeFor' | 'jobResource' | 'authorize'>,
  ctx: WorkspaceContext,
  interviewId: string,
  recruiters = false,
): Promise<Interview> {
  const interview = await ports.storeFor(ctx.tx).find(ctx.workspaceId, interviewId);
  if (!interview) throw new InterviewError('interview_not_found');
  if (!holdsScorecard(ctx, interview) && !(recruiters && ctx.role === 'recruiter')) throw new ForbiddenError();
  // SAFETY: the job comes from the stored interview. One the member cannot reach (a hiring owner or interviewer
  // with no grant on it, ADR-005 point 6) is refused, even for the interview's own interviewer.
  const job = await ports.jobResource(ctx, interview.jobId);
  if (!job) throw new ForbiddenError();
  await ports.authorize(ctx, 'scorecard.submit', job);
  return interview;
}

const open = (interview: Interview) => interview.status !== 'completed' && interview.status !== 'cancelled';

/** Throws unless the scorecard still takes a draft: `scorecard_submitted` when completed, `scorecard_closed` when cancelled. */
export function draftOpen(interview: Interview) {
  if (interview.status === 'completed') throw new InterviewError('scorecard_submitted');
  if (!open(interview)) throw new InterviewError('scorecard_closed');
}

export function interviewUseCases(ports: Ports) {
  const { storeFor, authorize, jobResource, now } = ports;
  // SAFETY: the link only for whoever may change it (admins and recruiters) or holds the interview; anyone else learns
  // only which tool is saved (AIV-P1-197).
  const shown =
    (ctx: WorkspaceContext) =>
    (interview: Interview): InterviewView => ({
      ...interview,
      status: effectiveStatus(interview, now()),
      meetingUrl:
        !JOB_SCOPED_ROLES.includes(ctx.role) || interview.interviewerUserId === ctx.userId
          ? interview.meetingUrl
          : null,
      meetingTool: interview.meetingUrl === null ? null : meetingToolOf(interview.meetingUrl),
    });

  /** Stores the link (or its removal) on an interview whose stored status is `from`, and audits it last. */
  async function storeMeetingLink(
    ctx: WorkspaceContext,
    interview: Interview,
    from: InterviewStatus,
    url: string | null,
  ) {
    if (!ports.auditMeetingLink) throw new Error('The meeting link audit is not wired in this app');
    if (!(await storeFor(ctx.tx).setMeetingUrl(ctx.workspaceId, interview.id, from, url)))
      throw new InterviewError('status_move');
    await ports.auditMeetingLink(ctx, {
      interviewId: interview.id,
      set: url !== null,
      tool: url === null ? null : meetingToolOf(url),
    });
  }

  /** The stored interview when the context may see it: its job visible and, for an interviewer, their own. */
  async function visible(ctx: WorkspaceContext, interviewId: string) {
    const interview = await storeFor(ctx.tx).find(ctx.workspaceId, interviewId);
    if (!interview || (ownOnly(ctx) && interview.interviewerUserId !== ctx.userId)) return null;
    // The job comes from the stored interview, never the request; one the context cannot see hides the interview.
    const job = await jobResource(ctx, interview.jobId);
    return job && { interview, job };
  }

  /**
   * The plan a job uses: its own, else the workspace default, else the built-in one; with `jobId` null, the default.
   * Read in the caller's transaction; the caller has authorised it.
   */
  async function planFor(ctx: WorkspaceContext, jobId: string | null): Promise<PlanSource> {
    const store = storeFor(ctx.tx);
    const own = jobId && (await store.findPlan(ctx.workspaceId, jobId));
    if (own) return { rounds: own, source: 'job' };
    const workspace = await store.findPlan(ctx.workspaceId, null);
    return workspace ? { rounds: workspace, source: 'workspace' } : { rounds: BUILT_IN_PLAN, source: 'built_in' };
  }

  /** The stored interview and its job, as the context sees them; one it cannot see is `interview_not_found`. */
  async function scheduledOn(ctx: WorkspaceContext, interviewId: string) {
    const interview = await storeFor(ctx.tx).find(ctx.workspaceId, interviewId);
    // The job comes from the stored interview; one the context cannot see hides the interview.
    const job = interview && (await jobResource(ctx, interview.jobId));
    if (!interview || !job) throw new InterviewError('interview_not_found');
    return { interview, job };
  }

  /**
   * What scheduling checks before it writes, reading only (AIV-P2-007; shared with `checkSchedule`, AIV-P1-236):
   * authorised first, so a granted interviewer or hiring owner is refused (403), not told it does not exist; then the
   * interview, when there is one yet, has no time, the time is after now, and the interviewer may interview on the job
   * and inherits no draft. Returns when the interviewer already has another interview within the hour, or null.
   */
  async function slotClash(
    ctx: WorkspaceContext,
    job: JobResource,
    interview: Interview | null,
    slot: { scheduledAt: Date; interviewerUserId: string },
  ): Promise<Date | null> {
    await authorize(ctx, 'interview.schedule', job);
    // shortcut: only an interview with no time yet is scheduled; moving a scheduled one waits for a reschedule ticket.
    if (interview && interview.status !== 'to_schedule') throw new InterviewError('not_schedulable');
    if (slot.scheduledAt <= now()) throw new InterviewError('time_in_past');
    if (!(await ports.canInterview(ctx, slot.interviewerUserId, job)))
      throw new InterviewError('interviewer_not_on_job');
    const store = storeFor(ctx.tx);
    // SAFETY: a draft is its interviewer's unsubmitted word (holdsScorecard): a new interviewer never inherits it.
    if (
      interview &&
      slot.interviewerUserId !== interview.interviewerUserId &&
      (await store.findDraft(ctx.workspaceId, interview.id))
    )
      throw new InterviewError('interviewer_has_draft');
    const others = (await store.list(ctx.workspaceId, ['scheduled', 'in_progress'], slot.interviewerUserId)).filter(
      (other) => other.id !== interview?.id,
    );
    return clashingAt(slot.scheduledAt, others);
  }

  /** The round's interviews of `interview`'s application that are not cancelled, itself included. */
  const roundOf = async (ctx: WorkspaceContext, interview: Interview) =>
    (await storeFor(ctx.tx).forApplication(ctx.workspaceId, interview.applicationId)).filter(
      (other) => other.round === interview.round && other.status !== 'cancelled',
    );

  /**
   * Puts `interviewerUserId` on the round of the scheduled `interview` (AIV-P1-281): an interview of their own at the
   * same time, with its own scorecard. The caller has authorised `interview.schedule` on `job`.
   * shortcut: a panel member's other interviews are not checked for a clash; add it when panels are common.
   */
  async function addToRound(ctx: WorkspaceContext, job: JobResource, interview: Interview, interviewerUserId: string) {
    if (!ports.auditPanel) throw new Error('The panel audit is not wired in this app');
    if (!(await ports.canInterview(ctx, interviewerUserId, job))) throw new InterviewError('interviewer_not_on_job');
    if ((await roundOf(ctx, interview)).some((other) => other.interviewerUserId === interviewerUserId))
      throw new InterviewError('already_on_panel');
    const added: Interview = {
      ...interview,
      id: ports.newId(),
      interviewerUserId,
      status: 'scheduled',
      createdBy: ctx.userId,
      createdAt: now(),
    };
    await storeFor(ctx.tx).insert(added);
    await ports.publishInterviewScheduled(ctx.tx, added);
    return added;
  }

  const useCases = {
    /**
     * A job's interview rounds (AIV-P2-095) for anyone who may see its interviews; with `jobId` null the workspace
     * default, for admins (`workspace.settings`). Null for a job the context cannot see.
     */
    async getRoundPlan(ctx: WorkspaceContext, jobId: string | null): Promise<RoundPlanView | null> {
      if (jobId === null) {
        await authorize(ctx, 'workspace.settings');
      } else {
        const job = await jobResource(ctx, jobId);
        if (!job) return null;
        await authorize(ctx, 'interview.view', job);
      }
      return {
        ...(await planFor(ctx, jobId)),
        roundsInUse: await storeFor(ctx.tx).highestRound(ctx.workspaceId, jobId),
      };
    },

    /**
     * Replaces a job's rounds (admins and recruiters on the job, `interview.schedule`), or with `jobId` null the
     * workspace default (admins). A job's chosen competencies must be in its approved rubric; the default names none, as
     * it belongs to no rubric. A round that already has interviews stays: a job's plan never shrinks below its own
     * interviews, nor the default below those of the jobs that use it. Interviews
     * already planned keep the name and format they were planned with. Contacts nobody and changes no score or stage.
     */
    async saveRoundPlan(ctx: WorkspaceContext, jobId: string | null, raw: RoundPlan): Promise<void> {
      const rounds = roundPlanSchema.parse(raw);
      const chosen = rounds.flatMap((r) => r.competencyIds ?? []);
      const store = storeFor(ctx.tx);
      if (jobId === null) {
        await authorize(ctx, 'workspace.settings');
        if (chosen.length) throw new InterviewError('competency_not_in_rubric');
      } else {
        const job = await jobResource(ctx, jobId);
        if (!job) throw new InterviewError('job_not_found');
        await authorize(ctx, 'interview.schedule', job);
        if (chosen.length) {
          const rubric = await ports.approvedRubric(ctx.tx, ctx.workspaceId, jobId);
          const inRubric = new Set(rubric?.competencies.map((c) => c.id));
          if (!chosen.every((id) => inRubric.has(id))) throw new InterviewError('competency_not_in_rubric');
        }
      }
      // shortcut: a round is its place in the plan, so only the count of rounds in use is checked here; the editor offers
      // no Remove or Move on those rounds (`roundsInUse`). Give rounds an identity if a client other than the editor saves.
      // SAFETY: with no job, the interviews of every job with no plan of its own, which run on the default.
      // shortcut: the highest round is read before the plan is written (read committed), so an interview planned in a
      // round removed at the same moment can outlive it; take an advisory lock on the job in both paths if it is seen.
      if (rounds.length < (await store.highestRound(ctx.workspaceId, jobId))) throw new InterviewError('round_in_use');
      await store.savePlan({
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        jobId,
        rounds,
        updatedBy: ctx.userId,
        updatedAt: now(),
      });
    },

    /**
     * The next round of a held interview (AIV-P2-096): the same application in the round after it on the job's plan,
     * with the member as interviewer until it is scheduled and the round's competencies (`createInterview`). Admins
     * and recruiters on the job. Refused once the application has an interview in that round or a later one, so a
     * double click plans one. Contacts nobody and changes no stage: the hiring owner's decision does (AGENTS.md 1.5).
     */
    async planNextRound(ctx: WorkspaceContext, interviewId: string): Promise<{ interviewId: string }> {
      const interview = await storeFor(ctx.tx).find(ctx.workspaceId, interviewId);
      const job = interview && (await jobResource(ctx, interview.jobId));
      if (!interview || !job) throw new InterviewError('interview_not_found');
      await authorize(ctx, 'interview.schedule', job);
      if (interview.status !== 'completed') throw new InterviewError('interview_not_held');
      // shortcut: an application the hiring owner has decided on (not advanced, or past this round) can still be
      // planned a round; nobody is contacted, so it only adds work. Read intake's stage here when a decision closes one.
      const next = interview.round + 1;
      // shortcut: two concurrent requests can both pass this read and plan the round twice; lock the application's
      // interviews (or add a unique index once panel rounds of several interviewers are modelled) if that is seen.
      const later = (await storeFor(ctx.tx).forApplication(ctx.workspaceId, interview.applicationId)).some(
        (other) => other.status !== 'cancelled' && other.round >= next,
      );
      if (later) throw new InterviewError('next_round_planned');
      return useCases.createInterview(ctx, {
        applicationId: interview.applicationId,
        round: next,
        interviewerUserId: ctx.userId,
      });
    },

    async getScorecard(ctx: WorkspaceContext, interviewId: string): Promise<Scorecard | null> {
      const found = await visible(ctx, interviewId);
      if (!found) return null;
      await authorize(ctx, 'interview.view', found.job);
      const holds = holdsScorecard(ctx, found.interview);
      return {
        interview: shown(ctx)(found.interview),
        canEdit: holds && open(found.interview),
        draft: holds ? await storeFor(ctx.tx).findDraft(ctx.workspaceId, interviewId) : null,
      };
    },

    async saveScorecardDraft(ctx: WorkspaceContext, interviewId: string, raw: ScorecardDraft): Promise<void> {
      const draft = scorecardDraftSchema.parse(raw);
      const interview = await scorecardHolder(ports, ctx, interviewId);
      draftOpen(interview);
      const ids = draft.competencies.map((c) => c.competencyId);
      if (new Set(ids).size !== ids.length || !ids.every((id) => interview.competencyIds.includes(id)))
        throw new InterviewError('competency_not_in_interview');
      // A draft's questions are stored as the browser sent them; the submit (AIV-P2-006) rebuilds them on the questions
      // the page shows before it reads `assessedRatings`, so a made-up question never leaves a competency unscored.
      await storeFor(ctx.tx).saveDraft({
        ...draft,
        workspaceId: ctx.workspaceId,
        interviewId,
        updatedBy: ctx.userId,
        updatedAt: now(),
      });
    },

    async createInterview(ctx: WorkspaceContext, raw: CreateInterviewInput): Promise<{ interviewId: string }> {
      const input = createInterviewInputSchema.parse(raw);
      const application = await ports.findApplication(ctx.tx, ctx.workspaceId, input.applicationId);
      // The job comes from the stored application: a job the context cannot see reads as no application.
      const job = application && (await jobResource(ctx, application.jobId));
      if (!application || !job) throw new InterviewError('application_not_found');
      await authorize(ctx, 'interview.schedule', job);
      const rubric = await ports.approvedRubric(ctx.tx, ctx.workspaceId, job.jobId);
      if (!rubric) throw new InterviewError('rubric_not_approved');
      const inRubric = new Set(rubric.competencies.map((c) => c.id));
      const { rounds: plan } = await planFor(ctx, job.jobId);
      const planned = plan[input.round - 1];
      if (!planned) throw new InterviewError('round_not_in_plan');
      const chosen =
        input.competencyIds ??
        (await roundCompetencies(planned, inRubric, () => {
          if (!ports.interviewGaps) throw new Error('Evidence gaps are not wired in this app');
          return ports.interviewGaps(ctx, application.personId, job.jobId);
        }));
      const competencyIds = [...new Set(chosen)];
      if (!competencyIds.every((id) => inRubric.has(id))) throw new InterviewError('competency_not_in_rubric');
      if (!(await ports.canInterview(ctx, input.interviewerUserId, job)))
        throw new InterviewError('interviewer_not_on_job');
      const scheduledAt = input.scheduledAt ?? null;
      const interview: Interview = {
        id: ports.newId(),
        workspaceId: ctx.workspaceId,
        applicationId: input.applicationId,
        jobId: job.jobId,
        candidateId: application.personId,
        round: input.round,
        roundName: planned.name,
        roundFormat: planned.format,
        interviewerUserId: input.interviewerUserId,
        scheduledAt,
        status: scheduledAt ? 'scheduled' : 'to_schedule',
        rubricVersionId: rubric.id,
        competencyIds,
        meetingUrl: null,
        createdBy: ctx.userId,
        createdAt: now(),
      };
      await storeFor(ctx.tx).insert(interview);
      if (scheduledAt) await ports.publishInterviewScheduled(ctx.tx, interview);
      return { interviewId: interview.id };
    },

    async checkSchedule(
      ctx: WorkspaceContext,
      at: { interviewId: string } | { jobId: string },
      raw: ScheduleSlot,
    ): Promise<{ clashAt: Date | null }> {
      const slot = scheduleSlotSchema.parse(raw);
      if ('jobId' in at) {
        const job = await jobResource(ctx, z.uuid().parse(at.jobId));
        if (!job) throw new InterviewError('job_not_found');
        return { clashAt: await slotClash(ctx, job, null, slot) };
      }
      const { interview, job } = await scheduledOn(ctx, at.interviewId);
      return { clashAt: await slotClash(ctx, job, interview, slot) };
    },

    async scheduleInterview(
      ctx: WorkspaceContext,
      raw: ScheduleInterviewInput,
      alongside?: (interviewIds: string[]) => Promise<void>,
    ): Promise<ScheduleResult> {
      const input = scheduleInterviewInputSchema.parse(raw);
      const { interview, job } = await scheduledOn(ctx, input.interviewId);
      const clashAt = await slotClash(ctx, job, interview, input);
      if (clashAt && !input.keepClash) return { status: 'clash', clashAt };
      const panel = [...new Set(input.panel)].filter((userId) => userId !== input.interviewerUserId);
      const store = storeFor(ctx.tx);
      if (
        !(await store.schedule(
          ctx.workspaceId,
          interview.id,
          interview.status,
          input.scheduledAt,
          input.interviewerUserId,
        ))
      )
        throw new InterviewError('status_move');
      const scheduled: Interview = {
        ...interview,
        scheduledAt: input.scheduledAt,
        interviewerUserId: input.interviewerUserId,
        status: 'scheduled',
      };
      // The event starts the interview guide (AIV-P2-003); the candidate's invitation is a separate, confirmed step.
      await ports.publishInterviewScheduled(ctx.tx, scheduled);
      // The panel's interviews carry the same link; its one audit entry is the scheduled interview's, below.
      const added = [];
      for (const userId of panel)
        added.push(await addToRound(ctx, job, { ...scheduled, meetingUrl: input.meetingUrl ?? null }, userId));
      // The caller's writes (each interviewer's email, AIV-P2-091) go before the audit entries, which stay last.
      await alongside?.([interview.id, ...added.map((a) => a.id)]);
      for (const a of added)
        await ports.auditPanel?.(ctx, {
          interviewId: a.id,
          interviewerUserId: a.interviewerUserId,
          added: true,
          note: null,
        });
      // In the same transaction, its audit entry last (AGENTS.md 3.6).
      if (input.meetingUrl) await storeMeetingLink(ctx, interview, 'scheduled', input.meetingUrl);
      return { status: 'scheduled' };
    },

    /**
     * Adds an interviewer to a scheduled round (AIV-P1-281), such as a guest interviewer who has accepted their
     * invitation: admins and recruiters on the job. Their own interview at the round's time; `alongside` queues their
     * email before the audit entry, which records who added them and why.
     */
    async addInterviewer(
      ctx: WorkspaceContext,
      interviewId: string,
      raw: { interviewerUserId: string; reason: string },
      alongside?: (interviewId: string) => Promise<void>,
    ): Promise<{ interviewId: string }> {
      const interviewerUserId = z.uuid().parse(raw.interviewerUserId);
      const reason = panelReasonSchema.parse(raw.reason);
      const { interview, job } = await scheduledOn(ctx, interviewId);
      await authorize(ctx, 'interview.schedule', job);
      if (interview.status !== 'scheduled' || !interview.scheduledAt) throw new InterviewError('not_schedulable');
      const added = await addToRound(ctx, job, interview, interviewerUserId);
      await alongside?.(added.id);
      await ports.auditPanel?.(ctx, { interviewId: added.id, interviewerUserId, added: true, note: reason });
      return { interviewId: added.id };
    },

    /**
     * Marks an interviewer "not taking part" (AIV-P1-281): their interview is cancelled, so the round completes on the
     * others' scorecards. Admins and recruiters on the job, with a reason, audited last. Refused for the round's last
     * interviewer (`panel_last`) and once submitted (`status_move`).
     */
    async withdrawInterviewer(ctx: WorkspaceContext, interviewId: string, rawReason: string): Promise<void> {
      const reason = panelReasonSchema.parse(rawReason);
      const { interview, job } = await scheduledOn(ctx, interviewId);
      await authorize(ctx, 'interview.schedule', job);
      if (!ports.auditPanel) throw new Error('The panel audit is not wired in this app');
      if ((await roundOf(ctx, interview)).every((other) => other.id === interview.id))
        throw new InterviewError('panel_last');
      if (
        !canMove(interview.status, 'cancelled') ||
        !(await storeFor(ctx.tx).moveStatus(ctx.workspaceId, interview.id, interview.status, 'cancelled'))
      )
        throw new InterviewError('status_move');
      await ports.auditPanel(ctx, {
        interviewId,
        interviewerUserId: interview.interviewerUserId,
        added: false,
        note: reason,
      });
    },

    async setMeetingLink(ctx: WorkspaceContext, interviewId: string, raw: string | null): Promise<void> {
      const url = meetingLinkSchema.parse(raw);
      const interview = await storeFor(ctx.tx).find(ctx.workspaceId, interviewId);
      // As scheduling: authorised before anything else, so a granted interviewer or hiring owner gets 403, not "not found".
      const job = interview && (await jobResource(ctx, interview.jobId));
      if (!interview || !job) throw new InterviewError('interview_not_found');
      // SAFETY: admins and recruiters on the job only; an interviewer or hiring owner is refused (AIV-P1-197).
      await authorize(ctx, 'interview.schedule', job);
      if (interview.status === 'completed' || interview.status === 'cancelled')
        throw new InterviewError('interview_ended');
      if (interview.meetingUrl === url) return;
      await storeMeetingLink(ctx, interview, interview.status, url);
    },

    async startInterview(ctx: WorkspaceContext, interviewId: string): Promise<void> {
      const found = await visible(ctx, interviewId);
      if (!found) throw new InterviewError('interview_not_found');
      const { interview, job } = found;
      await authorize(ctx, 'interview.conduct', job);
      // A hiring owner or interviewer runs only the interviews they are the interviewer on.
      if (JOB_SCOPED_ROLES.includes(ctx.role) && interview.interviewerUserId !== ctx.userId) throw new ForbiddenError();
      if (!canMove(effectiveStatus(interview, now()), 'in_progress')) throw new InterviewError('status_move');
      if (!(await storeFor(ctx.tx).moveStatus(ctx.workspaceId, interviewId, interview.status, 'in_progress')))
        throw new InterviewError('status_move');
    },

    async getInterview(ctx: WorkspaceContext, interviewId: string): Promise<InterviewView | null> {
      const found = await visible(ctx, interviewId);
      if (!found) return null;
      await authorize(ctx, 'interview.view', found.job);
      return shown(ctx)(found.interview);
    },

    // shortcut: no paging; a pilot workspace holds tens of interviews, page here past ~500.
    async listInterviews(ctx: WorkspaceContext, filter: InterviewFilter): Promise<InterviewView[]> {
      // Workspace-wide roles are checked here; job-scoped ones per job below (with no job they fail closed).
      if (!JOB_SCOPED_ROLES.includes(ctx.role)) await authorize(ctx, 'interview.view');
      const rows = await storeFor(ctx.tx).list(
        ctx.workspaceId,
        filter === 'ongoing' ? ONGOING : ['completed'],
        ownOnly(ctx) ? ctx.userId : undefined,
      );
      // Each job checked once against the context: one it cannot see (not granted) drops its interviews.
      const seen = new Map<string, boolean>();
      for (const jobId of new Set(rows.map((r) => r.jobId))) {
        const job = await jobResource(ctx, jobId);
        if (job) await authorize(ctx, 'interview.view', job);
        seen.set(jobId, !!job);
      }
      return rows.filter((r) => seen.get(r.jobId)).map(shown(ctx));
    },

    /** The demo seed's reset (AIV-P2-001): admins; refuses unless the workspace is flagged synthetic. */
    async purgeSyntheticInterviews(ctx: WorkspaceContext): Promise<void> {
      await authorize(ctx, 'workspace.settings');
      if (!(await ports.isSyntheticWorkspace(ctx))) throw new InterviewError('not_synthetic');
      await storeFor(ctx.tx).deleteAll(ctx.workspaceId);
    },
  };
  return useCases;
}
