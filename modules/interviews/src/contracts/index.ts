// The only public surface of @credalent/interviews (ADR-002).
import type { EventDefinition } from '@credalent/db/outbox';
import type { WorkspaceContext } from '@credalent/workspaces';
import { z } from 'zod';
import type {
  CreateInterviewInput,
  InterviewFilter,
  RoundPlanView,
  ScheduleInterviewInput,
  ScheduleResult,
  ScheduleSlot,
  Scorecard,
} from '../application/interviews.ts';
import type { StoredGuide } from '../application/guide.ts';
import type { SubmitScorecardInput, SubmittedScorecard } from '../application/submit.ts';
import type { GuideStatus } from '../domain/guide.ts';
import type { MeetingSummaryView, ScorePreview } from '../application/summary.ts';
import type { TranscriptView } from '../application/transcripts.ts';
import type { InterviewView } from '../domain/interview.ts';
import type { RoundPlan } from '../domain/roundPlan.ts';
import type { ScorecardDraft, ScorecardRatings } from '../domain/scorecard.ts';

export { InterviewError, PANEL_MAX, scorecardDueDays } from '../domain/interview.ts';
export type { Interview, InterviewErrorCode, InterviewStatus, InterviewView } from '../domain/interview.ts';
export type { StoredGuide } from '../application/guide.ts';
export { AI_POLICIES, GUIDE_STATUSES, type GuideGap, type GuideStatus } from '../domain/guide.ts';
export { MEETING_URL_MAX, meetingToolOf, meetingUrlSchema, type MeetingTool } from '../domain/meetingLink.ts';
export {
  MAX_ROUNDS,
  ROUND_FORMATS,
  ROUND_NAME_MAX,
  roundPlanSchema,
  type PlanRound,
  type RoundFormat,
  type RoundPlan,
} from '../domain/roundPlan.ts';
export type { MeetingSummaryView, ScorePreview } from '../application/summary.ts';
export type { TranscriptView } from '../application/transcripts.ts';
export {
  clock,
  LINE_TEXT_MAX,
  PROPOSAL_NOTES,
  SPEAKER_ROLES,
  TRANSCRIPT_MAX_LINES,
  TRANSCRIPT_RETENTION_DAYS,
  transcriptLinesSchema,
  type ProposalNote,
  type SpeakerRole,
  type TranscriptLine,
} from '../domain/transcript.ts';
export {
  FINDINGS,
  includedByDefault,
  lowersEvidence,
  SUMMARY_MAX_CHARS,
  summaryTextSchema,
} from '../domain/summary.ts';
export type { Finding, Proposal, ProposalStatus, ProposedStrength, SummaryStatus } from '../domain/summary.ts';
export type {
  CreateInterviewInput,
  InterviewFilter,
  RoundPlanView,
  ScheduleInterviewInput,
  ScheduleResult,
  ScheduleSlot,
  Scorecard,
} from '../application/interviews.ts';
export type { SubmitScorecardInput, SubmittedScorecard } from '../application/submit.ts';
export {
  assessedRatings,
  MARKS,
  NOTE_MAX,
  notAssessed,
  RATINGS,
  rebuildDraft,
  RECOMMENDATIONS,
  scorecardDraftSchema,
  scorecardRatingsSchema,
  toInterviewNoteEvidence,
  nothingAssessed,
  unexplained,
} from '../domain/scorecard.ts';
export type {
  DraftCompetency,
  InterviewNoteEvidence,
  Mark,
  Rating,
  Recommendation,
  ScorecardDraft,
  ScorecardRatings,
} from '../domain/scorecard.ts';

const interviewEvent = z.strictObject({ interviewId: z.uuid(), applicationId: z.uuid() });

/**
 * Written to `interviews.outbox` in the transaction that gives an interview a time. Strict and opaque ids only, so a
 * name or a time in the payload is refused (AGENTS.md 1.2, 3.1).
 */
export const InterviewScheduledV1 = {
  type: 'InterviewScheduled.v1',
  payload: interviewEvent,
} satisfies EventDefinition<z.infer<typeof interviewEvent>>;

/** Written by the scorecard submit that completes an interview (AIV-P2-006), the same shape as `InterviewScheduled.v1`. */
export const InterviewCompletedV1 = {
  type: 'InterviewCompleted.v1',
  payload: interviewEvent,
} satisfies EventDefinition<z.infer<typeof interviewEvent>>;

const summaryEvent = z.strictObject({ summaryId: z.uuid(), interviewId: z.uuid() });

/**
 * Written to `interviews.outbox` in the transaction that stores a pasted meeting summary (AIV-P1-115); the worker's
 * job `interviews.summary.analyse` then proposes a rating per competency from it, to fill the scorecard draft. Strict and opaque ids only: the summary's
 * text stays in `interviews.meeting_summaries` (AGENTS.md 1.2, 3.1).
 */
export const MeetingSummarySubmittedV1 = {
  type: 'MeetingSummarySubmitted.v1',
  payload: summaryEvent,
} satisfies EventDefinition<z.infer<typeof summaryEvent>>;

/** Every call takes the request context from `WorkspacesContract.withWorkspace` and runs in its scoped transaction. */
export interface InterviewsContract {
  /**
   * An interview of one application on the job it belongs to, for a round, with an interviewer and the competencies to
   * investigate. The round is a number on the job's plan, and its name and format are copied from it; with no
   * `competencyIds`, the round's own, or the candidate's evidence gaps. With `scheduledAt` it is `scheduled` and
   * writes `InterviewScheduled.v1`; without, it is `to_schedule` ("Not scheduled yet"). Admins and recruiters on the job (`interview.schedule`). Throws, writing nothing:
   * `InterviewError` `application_not_found` (unknown, or its job hidden from the context), `rubric_not_approved`,
   * `competency_not_in_rubric` (a competency not in the approved version), `interviewer_not_on_job` (not an active
   * member who can see the job), `round_not_in_plan` (past the plan's last round); `ForbiddenError` for any other role;
   * a zod error for a malformed input; a plain `Error` when the round needs the candidate's gaps and the app wired no
   * `interviewGaps`.
   */
  createInterview(ctx: WorkspaceContext, input: CreateInterviewInput): Promise<{ interviewId: string }>;
  /**
   * A job's interview rounds (AIV-P2-095): its own plan, else the workspace default, else three built-in rounds. For
   * anyone who may see the job's interviews (`interview.view`); null for a job the context cannot see. With `jobId`
   * null, the workspace default, for admins (`workspace.settings`). `roundsInUse`: the highest round the job's interviews
   * are in (for the default, those of jobs with no plan of their own), the rounds the editor keeps in place (AIV-P2-096).
   */
  getRoundPlan(ctx: WorkspaceContext, jobId: string | null): Promise<RoundPlanView | null>;
  /**
   * Replaces a job's rounds (admins and recruiters on the job) or, with `jobId` null, the workspace default (admins).
   * Throws `InterviewError` `job_not_found`, `competency_not_in_rubric` (not in the job's approved rubric, or any
   * competency on the default), `round_in_use` (fewer rounds than the job's interviews are in, or for the default, those
   * of the jobs with no plan of their own); `ForbiddenError`.
   */
  saveRoundPlan(ctx: WorkspaceContext, jobId: string | null, rounds: RoundPlan): Promise<void>;
  /**
   * Plans the round after a completed interview, on the job's plan, for the same application (AIV-P2-096), with the
   * member as interviewer and no time. Admins and recruiters on the job. Throws `InterviewError` `interview_not_found`,
   * `interview_not_held` (not completed), `next_round_planned` (that round or a later one exists), `round_not_in_plan`
   * (it was the plan's last round); `ForbiddenError`.
   */
  planNextRound(ctx: WorkspaceContext, interviewId: string): Promise<{ interviewId: string }>;
  /**
   * Gives a `to_schedule` interview its time and interviewer, and writes `InterviewScheduled.v1` (AIV-P2-007). Contacts
   * nobody. When the interviewer has another scheduled or running interview within the hour it returns `clash` and
   * writes nothing, unless `keepClash`. Admins and recruiters on the job (`interview.schedule`; `ForbiddenError`
   * otherwise). With `meetingUrl` it also stores the link, as `setMeetingLink` does, in the same transaction. Throws
   * `InterviewError` `interview_not_found`, `not_schedulable` (it has a time, or started or ended),
   * `time_in_past` (not after the clock's now), `interviewer_not_on_job`, `interviewer_has_draft` (a new interviewer
   * while the current one holds a scorecard draft), `status_move` (changed meanwhile).
   */
  /**
   * `alongside` runs in the schedule's transaction once it is stored, with the interview and each panel member's own
   * interview (`panel`, AIV-P1-281: same time, each audited as `interview.interviewer_added`), before the audit entries.
   */
  scheduleInterview(
    ctx: WorkspaceContext,
    input: ScheduleInterviewInput,
    alongside?: (interviewIds: string[]) => Promise<void>,
  ): Promise<ScheduleResult>;
  /**
   * Admins and recruiters on the job (AIV-P1-281): adds an interviewer who may interview on the job to a scheduled
   * round, as an interview of their own at its time; `alongside` queues their email. Throws `already_on_panel`,
   * `interviewer_not_on_job`, `not_schedulable`. Audited with the reason.
   */
  addInterviewer(
    ctx: WorkspaceContext,
    interviewId: string,
    input: { interviewerUserId: string; reason: string },
    alongside?: (interviewId: string) => Promise<void>,
  ): Promise<{ interviewId: string }>;
  /**
   * Admins and recruiters on the job (AIV-P1-281): "not taking part": cancels one interviewer's interview of a round
   * with others, so the round completes on theirs. Throws `panel_last`, `status_move`. Audited with the reason.
   */
  withdrawInterviewer(ctx: WorkspaceContext, interviewId: string, reason: string): Promise<void>;
  /**
   * What `scheduleInterview` would say about a time and interviewer, writing nothing (AIV-P1-236): for a stored
   * interview, or for a job's interview not created yet (choosing a candidate with a time, AIV-P1-247). The same rule
   * and the same refusals, plus `job_not_found` for a job the context cannot see; `clashAt` is the interviewer's other
   * interview within the hour, or null.
   */
  checkSchedule(
    ctx: WorkspaceContext,
    at: { interviewId: string } | { jobId: string },
    slot: ScheduleSlot,
  ): Promise<{ clashAt: Date | null }>;
  /**
   * Sets, changes or (with null) removes the interview's meeting link (AIV-P1-197, ADR-019): an https Teams, Google
   * Meet or Zoom link, audited as `interview.meeting_link_set` or `interview.meeting_link_removed` with the tool's name,
   * never the link. Admins and recruiters on the job (`interview.schedule`; `ForbiddenError` otherwise). Throws
   * `InterviewError` `interview_not_found`, `interview_ended` (completed or cancelled), `status_move` (ended meanwhile);
   * a zod error for a refused link, whose message never repeats it. The same link again changes and audits nothing.
   */
  setMeetingLink(ctx: WorkspaceContext, interviewId: string, url: string | null): Promise<void>;
  /**
   * Moves an interview to `in_progress` from `to_schedule`, `scheduled` or `scorecard_due` (`status_move` otherwise).
   * Admins and recruiters on the job; hiring owners and interviewers only on the interviews they hold
   * (`ForbiddenError`). An interview the context cannot see is `interview_not_found`.
   */
  startInterview(ctx: WorkspaceContext, interviewId: string): Promise<void>;
  /**
   * Ongoing (`to_schedule`, `scheduled`, `in_progress`, `scorecard_due`) or completed interviews, soonest first and those
   * with no time last, each with the status to show now. Only jobs the context can see; an interviewer sees their own.
   */
  listInterviews(ctx: WorkspaceContext, filter: InterviewFilter): Promise<InterviewView[]>;
  /** One interview with the status to show now, or null when the context cannot see it (as in `listInterviews`). */
  getInterview(ctx: WorkspaceContext, interviewId: string): Promise<InterviewView | null>;
  /**
   * An interview (as `getInterview`, null when the context cannot see it) with its scorecard draft (AIV-P2-004). The
   * draft is returned only to the interview's interviewer and to admins; `canEdit` is theirs while the interview is not
   * completed or cancelled. Reads nothing of the assessment.
   */
  getScorecard(ctx: WorkspaceContext, interviewId: string): Promise<Scorecard | null>;
  /**
   * The interview's guide (AIV-P2-003): `ready` with its competencies' descriptions, questions, live tasks and probes,
   * `no_gaps`, or `failed` ("Guide could not be generated"). Null before the worker has stored one, or when the
   * context cannot see the interview (as `getInterview`). Reads only.
   */
  getGuide(ctx: WorkspaceContext, interviewId: string): Promise<StoredGuide | null>;
  /** Each ongoing interview the context sees (as `listInterviews`) that has a guide, with its status. */
  guideStatuses(ctx: WorkspaceContext): Promise<Map<string, GuideStatus>>;
  /**
   * The "Walk through ..." probes of the candidate's newest ready guide on the job, for the profile's "Needs live
   * verification" (`candidate.view` on the job; none for a job the context cannot see).
   */
  guideProbes(
    ctx: WorkspaceContext,
    candidateId: string,
    jobId: string,
  ): Promise<{ competencyId: string; text: string }[]>;
  /**
   * Stores the interview's scorecard draft, replacing the earlier one. It changes no score, stage or status: the
   * assessment changes only when the scorecard is submitted (AIV-P2-006). Only the interview's interviewer, on a job
   * they can reach, or a workspace admin: `ForbiddenError`, storing nothing, for anyone else, an interviewer or hiring
   * owner with no grant on the job included. Throws `InterviewError` `interview_not_found`, `scorecard_submitted` (completed:
   * "Already submitted"), `scorecard_closed` (cancelled), `competency_not_in_interview` (a competency the interview does not test, or one listed twice); a zod
   * error for a draft that is not `scorecardDraftSchema`.
   */
  saveScorecardDraft(ctx: WorkspaceContext, interviewId: string, draft: ScorecardDraft): Promise<void>;
  /**
   * What the scorecard's ratings would do to the candidate's latest assessment (AIV-P2-005): the assessment's
   * `previewScoreChange` on the interview, strength and proven level before and after per rated competency and the
   * backed score. Writes nothing. Who as `saveScorecardDraft`: its interviewer or a workspace admin, on a job they can
   * reach (`scorecard.submit`); anyone else, a recruiter or hiring owner included, gets `ForbiddenError`. Throws
   * `InterviewError` `interview_not_found`, `not_assessed` (no assessment yet) and `preview_changed` (the assessment
   * refused it: not the latest, evidence not yet scored, an interview not held); a zod error for malformed ratings.
   */
  previewScorecardRatings(ctx: WorkspaceContext, interviewId: string, ratings: ScorecardRatings): Promise<ScorePreview>;
  /**
   * Submits the interview's stored scorecard draft (AIV-P2-006), in the caller's one transaction: the interview is
   * `completed` (from `to_schedule`, `in_progress` or `scorecard_due`) and writes `InterviewCompleted.v1`; the draft,
   * rebuilt on the questions the page shows, is kept as the submitted scorecard, its recommendation included (it changes
   * no stage); each rated competency's note is recorded as `interview_note` evidence ("Interviewer's scorecard, 26 Nov"),
   * except Partly shown, which the preview shows changing nothing;
   * and the ratings are applied through the assessment's `applyScoreChange` with `previewId`, each note as its reason,
   * so the new snapshot and one `score.changed` audit entry per rating are the last statements. A competency not assessed
   * in this round has no rating: no evidence, no change, no entry; it stays a gap. `previewId` is the
   * `previewScorecardRatings` result the person saw, null with nothing rated. Who as `saveScorecardDraft`. Throws, storing
   * nothing: `InterviewError` `interview_not_found`, `scorecard_submitted` ("Already submitted": a second submit, or a
   * double click), `scorecard_closed` (cancelled), `interview_not_held` (scheduled ahead), `scorecard_incomplete` (a
   * competency neither rated nor marked as not tested, or rated with no note), `not_assessed`, `competency_not_in_rubric`
   * and `preview_changed` (the assessment is not the one previewed); `ForbiddenError`; a zod error for a malformed input.
   */
  submitScorecard(ctx: WorkspaceContext, interviewId: string, input: SubmitScorecardInput): Promise<SubmittedScorecard>;
  /**
   * Stores a pasted meeting summary or call transcript on the interview (plain text, 1 to 60,000 characters) and writes
   * `MeetingSummarySubmitted.v1`, so the worker proposes what it shows per competency. It changes no score, evidence
   * or stage and is not audited: nothing has been decided (AGENTS.md 1.5). Who: its interviewer, a workspace admin, or
   * a recruiter, who looks after summaries for the interviewers (AIV-P2-106), each on a job they can reach;
   * `ForbiddenError`, storing nothing, for anyone else. Throws `InterviewError` `summary_empty`, `summary_too_long`, `interview_not_found`
   * (another workspace's too), `scorecard_submitted`, `scorecard_closed`, `interview_not_held` (still scheduled) and
   * `summary_pending` (an earlier summary is being analysed or waits for a decision).
   */
  submitMeetingSummary(ctx: WorkspaceContext, interviewId: string, text: string): Promise<{ summaryId: string }>;
  /**
   * Queues the analysis of the interview's newest stored transcript (AIV-P2-101): as `submitMeetingSummary`, but the
   * worker reads its lines by role, so a finding resting on an interviewer's question, or on a short reply to one, is
   * dropped ("Answer led by the interviewer · not counted"), a short or unattributed one is "Unclear in the
   * transcript", and each kept excerpt carries its line's time. No text is copied into the summary. Who as
   * `storeTranscript` (never a recruiter). Throws `InterviewError` `transcript_not_found`, `transcript_purged`
   * ("Transcript deleted after 30 days"), and those of `submitMeetingSummary` but the text's.
   */
  submitTranscriptSummary(ctx: WorkspaceContext, interviewId: string): Promise<{ summaryId: string }>;
  /**
   * The interview's newest meeting summary for who may act on it (as `submitMeetingSummary`), while its scorecard is
   * open (null otherwise): its status, "Unusual content in this summary", one proposal per competency the interview
   * tests (finding, the quoted excerpt, the reason) and the ids of the competencies already rated in the draft. Never
   * the summary's text or a rating. Writes nothing.
   */
  getMeetingSummary(ctx: WorkspaceContext, interviewId: string): Promise<{ summary: MeetingSummaryView | null } | null>;
  /**
   * Fills the interviewer's scorecard draft from the proposals of `competencyIds` (AIV-P2-097): each one's rating and
   * its excerpt, quoted, as the note; the draft's other competencies, marks and recommendation stay. The summary is
   * `filled` (the others' proposals declined), so it fills once. No score, evidence, stage or audit entry: the
   * scorecard submit is what scores. Returns the draft as stored to who holds the scorecard, null to a recruiter (the
   * draft is the interviewer's unsubmitted word). Who as `submitMeetingSummary`; a recruiter may not fill a competency
   * the interviewer has rated (`competency_rated`). Throws `InterviewError` `summary_not_found`, `summary_decided` (not
   * waiting for a decision), `proposal_not_found` (a competency the summary does not cover), `competency_rated`,
   * `scorecard_submitted`, `scorecard_closed`; anything thrown stores nothing.
   */
  fillScorecardFromSummary(
    ctx: WorkspaceContext,
    summaryId: string,
    competencyIds: readonly string[],
  ): Promise<ScorecardDraft | null>;
  /**
   * Declines every proposal: no draft, score, evidence or audit entry is written, and the summary stays on the
   * interview. Who as `submitMeetingSummary`. Throws `summary_not_found`, `summary_decided`.
   */
  declineSummaryProposals(ctx: WorkspaceContext, summaryId: string): Promise<void>;
  /**
   * The candidate, job and prompt version of a summary's proposal for a competency, for AI feedback on it (AIV-P1-126);
   * null when the workspace has no such proposal. Unauthorised: ids and a version only, and the caller authorises the
   * job before acting. Writes nothing.
   */
  proposalSubject(
    ctx: WorkspaceContext,
    summaryId: string,
    competencyId: string,
  ): Promise<{ candidateId: string; jobId: string; promptVersion: string | null } | null>;
  /**
   * Keeps the call's transcript by speaker and time (AIV-P2-099): `lines` as `transcriptLinesSchema` (roles, never
   * speaker names; at most 2,000 lines and 60,000 characters). Only with the candidate's consent to transcription in
   * force at the call's start (AIV-P1-200; no answer counts as no), and only the lines that end before a later
   * withdrawal. Its lines are purged `TRANSCRIPT_RETENTION_DAYS` later. Not audited: nothing is decided. Who: its
   * interviewer or a workspace admin, on a job they reach; `ForbiddenError`, storing nothing, for anyone else, a
   * recruiter included. Throws `InterviewError` `no_transcription_consent`, `transcript_empty`, `transcript_too_long`,
   * `transcript_invalid`, `interview_not_found` (another workspace's too), `scorecard_submitted`, `scorecard_closed`.
   */
  storeTranscript(ctx: WorkspaceContext, interviewId: string, lines: unknown): Promise<{ transcriptId: string }>;
  /**
   * The interview's newest transcript with its lines (none once purged), or null with none. Who as `storeTranscript`;
   * throws `ForbiddenError` or `interview_not_found` likewise. Writes nothing.
   */
  getTranscript(ctx: WorkspaceContext, interviewId: string): Promise<TranscriptView | null>;
  /**
   * The demo seed's reset (`pnpm db:seed --reset`): deletes the workspace's interviews. Admins. Throws
   * `InterviewError('not_synthetic')`, deleting nothing, unless the workspace is flagged synthetic. The flag is the only
   * check: interviews carry no synthetic mark of their own, so it deletes every one in a flagged workspace.
   */
  purgeSyntheticInterviews(ctx: WorkspaceContext): Promise<void>;
}
