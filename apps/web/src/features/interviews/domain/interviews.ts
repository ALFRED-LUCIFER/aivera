import type { TimeRange } from '@credalent/decisions';
import type { GuideStatus, InterviewStatus, MeetingTool } from '@credalent/interviews';
import { z } from 'zod';
import type { InterviewerOption } from './schedule.ts';

/** One row of the Interviews list (AIV-P2-002): names for people to read, joined on the server from opaque ids. */
export type InterviewRow = {
  id: string;
  /** Null: the person has no name yet. */
  candidate: string | null;
  job: string;
  round: number;
  /** The plan's name for the round (AIV-P2-095); null reads "Round N". */
  roundName: string | null;
  /** Their title in the workspace, else their name; null for the signed-in member, shown as "You". */
  interviewer: string | null;
  /** The interviewer's opaque user id, which the Schedule dialog starts from (AIV-P2-007). */
  interviewerUserId: string;
  /** ISO time; null while the interview has no time. */
  scheduledAt: string | null;
  /** On the viewer's calendar day: "Today, 14:00". */
  today: boolean;
  status: InterviewStatus;
  /** Whole calendar days since the interview, while its scorecard is due. */
  dueDays: number | null;
  competencies: string[];
  /**
   * The round after a completed one on the job's plan, which a member who plans interviews may plan (AIV-P2-096): its
   * number and name (null: "Round N"). Null when the plan has no further round, one is already planned, or the
   * member cannot plan interviews.
   */
  nextRound: { round: number; name: string | null } | null;
  /** The interview guide's status (AIV-P2-003): null before the worker stored one; read for ongoing rows only. */
  guide: GuideStatus | null;
  /**
   * The call's meeting link (AIV-P1-197): for admins, recruiters and the interviewer; null for anyone else, who reads
   * only which tool is saved (`meetingTool`), and with none.
   */
  meetingUrl: string | null;
  meetingTool: MeetingTool | null;
  /** The application and job the interview is of: whether its next round is planned, and on which plan. */
  applicationId: string;
  jobId: string;
  /**
   * A round with several interviewers (AIV-P1-281): how many of its interviews have their scorecard in, of those not
   * cancelled ("not taking part"); null for a round of one, and for an interviewer, who sees only their own.
   */
  panel: { submitted: number; of: number } | null;
  /**
   * The hiring owner said on the shortlist link they will join (AIV-P1-282), for admins and recruiters on an interview
   * not scheduled yet: the client's name, the job's hiring owner to pre-add to the panel (null with none), and the times
   * that suit them. Null otherwise.
   */
  ownerJoin: { client: string; userId: string | null; times: TimeRange[] } | null;
};

/** Each row's round progress among `among` (ongoing and completed; cancelled ones are not listed): `panel`. */
export const withPanels = <R extends InterviewRow>(rows: R[], among: InterviewRow[]): R[] =>
  rows.map((row) => {
    const round = among.filter((r) => r.applicationId === row.applicationId && r.round === row.round);
    const submitted = round.filter((r) => r.status === 'completed').length;
    return { ...row, panel: round.length > 1 ? { submitted, of: round.length } : null };
  });

export const PANEL_REASON_MAX = 500;
/**
 * A panel change (AIV-P1-281): with `interviewerUserId`, add them to the interview's round; without, the interview's
 * interviewer is not taking part. The dialog checks it before Confirm; the server action again.
 */
export const panelChangeSchema = z.strictObject({
  interviewId: z.uuid(),
  interviewerUserId: z.uuid().optional(),
  reason: z.string().trim().min(1).max(PANEL_REASON_MAX),
});
export type PanelChangeResult = { ok: true } | { ok: false; error: 'onPanel' | 'failed' };

/** "Add interviewer" or "Not taking part" on one row of a round (AIV-P1-281); the controller builds it. */
export type PanelView = {
  row: InterviewRow | null;
  mode: 'add' | 'withdraw';
  onOpen: (row: InterviewRow, mode: 'add' | 'withdraw') => void;
  onClose: () => void;
  interviewerUserId: string;
  onInterviewerChange: (userId: string) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  canConfirm: boolean;
  /** Rejects when nothing changed, so the card says so; `onPanel` when the person is already in the round. */
  onConfirm: () => Promise<void>;
  error: 'onPanel' | null;
};

export const VIEWS = ['ongoing', 'completed'] as const;
export type InterviewView = (typeof VIEWS)[number];
export const parseView = (value: unknown): InterviewView => (value === 'completed' ? 'completed' : 'ongoing');

/** "Start interview": the controller hook builds it and the list only renders it. */
export type StartView = { pending: boolean; onStart: (interviewId: string) => void };

/** What "Plan the next round" did, as the list says it (AIV-P2-096). */
export type PlanNextOutcome =
  'planned' | 'next_round_planned' | 'round_not_in_plan' | 'rubric_not_approved' | 'refused';

/** "Plan the next round" (AIV-P2-096): the controller hook builds it and the list only renders it. */
export type PlanNextView = {
  pending: boolean;
  /** The last one's outcome; null before any. */
  outcome: PlanNextOutcome | null;
  onPlan: (interviewId: string) => void;
};

/**
 * Each completed row's next round on its job's plan (`plans`, round names by job), unless the same application has an
 * interview in that round or a later one among `rows` (ongoing and completed: a cancelled one plans nothing).
 */
export function withNextRounds(completed: InterviewRow[], rows: InterviewRow[], plans: Map<string, (string | null)[]>) {
  return completed.map((row) => {
    const plan = plans.get(row.jobId);
    const planned = rows.some((r) => r.applicationId === row.applicationId && r.round > row.round);
    const next = row.round + 1;
    return {
      ...row,
      nextRound: plan && next <= plan.length && !planned ? { round: next, name: plan[next - 1] ?? null } : null,
    };
  });
}

export type InterviewsData = Record<InterviewView, InterviewRow[]> & {
  /** How many people and jobs the completed interviews cover, for the summary line. */
  people: number;
  jobs: number;
  /** Who may be chosen as interviewer, for admins and recruiters; null for members who cannot schedule (AIV-P2-007). */
  interviewers: InterviewerOption[] | null;
  /** Email can be sent here (OUTBOUND, AIV-P1-165), so a saved time offers the candidate's invitation (AIV-P2-090). */
  canInvite: boolean;
};

/** The scorecard page of one interview (AIV-P2-004). */
export const scorecardHref = (interviewId: string) => `/app/interviews/${interviewId}`;

export type RowAction =
  | { kind: 'openScorecard'; href: string }
  /** No time yet: admins and recruiters schedule it (AIV-P2-007). */
  | { kind: 'schedule' }
  | { kind: 'scorecardDue'; days: number; href: string }
  /** A scheduled interview's guide (AIV-P2-003): ready (questions, or "No open gaps"), could not be generated, or none yet. */
  | { kind: 'guideReady'; href: string }
  | { kind: 'guideFailed'; href: string }
  | { kind: 'noGuide' }
  | null;

/**
 * What the Action column offers for a row beside "Start interview" (`startable`): Schedule while there is no time (for
 * those who may), the scorecard once the interview has started or its time has passed, nothing once completed.
 */
export function rowAction(
  { id, status, dueDays, guide }: Pick<InterviewRow, 'id' | 'status' | 'dueDays'> & { guide?: InterviewRow['guide'] },
  canSchedule = false,
): RowAction {
  if (status === 'to_schedule') return canSchedule ? { kind: 'schedule' } : null;
  if (status === 'in_progress') return { kind: 'openScorecard', href: scorecardHref(id) };
  // A scheduled interview whose time has passed reads as due, so this is how its scorecard is reached.
  if (status === 'scorecard_due') return { kind: 'scorecardDue', days: dueDays ?? 0, href: scorecardHref(id) };
  // "Guide ready" opens the guide on the scorecard page; claimed only once one is stored (AGENTS.md 1.6).
  if (status === 'scheduled' && guide === 'failed') return { kind: 'guideFailed', href: scorecardHref(id) };
  if (status === 'scheduled' && guide) return { kind: 'guideReady', href: scorecardHref(id) };
  if (status === 'scheduled') return { kind: 'noGuide' };
  return null;
}

/**
 * Whether the row offers "Start interview" (AIV-P1-165 §12), which marks the interview started and opens its
 * scorecard: an interview that has not started, for its interviewer (`interviewer` null: the signed-in member) or a
 * member who plans interviews (admins and recruiters). The interviews module decides again when it starts.
 */
export const startable = ({ status, interviewer }: Pick<InterviewRow, 'status' | 'interviewer'>, canSchedule = false) =>
  (status === 'to_schedule' || status === 'scheduled') && (canSchedule || interviewer === null);

// The Interviews artboard's order: what is under way, then what is coming, then scorecards overdue, then no time yet.
const ORDER: InterviewStatus[] = ['in_progress', 'scheduled', 'scorecard_due', 'to_schedule'];

/** Ongoing rows in the artboard's order. Within a status they keep the order they came in: soonest first. */
export const inListOrder = (rows: InterviewRow[]) =>
  rows.toSorted((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status));

/** Whether two instants fall on the same calendar day in `timeZone`. */
export function sameDay(a: Date, b: Date, timeZone: string) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone, dateStyle: 'short' });
  return day.format(a) === day.format(b);
}
