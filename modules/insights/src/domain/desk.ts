// My desk's rules (AIV-P2-016 to AIV-P2-018). Pure: the facts come from the other modules' contracts, read by the app.
import type { MetricValue } from './metrics.ts';

/** `YYYY-MM-DD` of `at` in `timeZone`. */
export const calendarDay = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** Whole calendar days from day `from` to day `to` (`YYYY-MM-DD`); negative when `to` is earlier. */
export const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/** Calendar days in `timeZone` since `since`: 0 is today, the desk's "Today". */
export const ageInDays = (since: Date, now: Date, timeZone: string): number =>
  Math.max(0, daysBetween(calendarDay(since, timeZone), calendarDay(now, timeZone)));

/** A desk queue item: what it waits on since, and the job it holds up. */
export type QueueItem = { since: Date; job: string };

/** Oldest first, each holding a role up longest; the same age by job title, so the order never shuffles. */
export const oldestFirst = <T extends QueueItem>(items: readonly T[]): T[] =>
  items.toSorted((a, b) => a.since.getTime() - b.since.getTime() || a.job.localeCompare(b.job));

// Pace (AIV-P2-018) is a rule, not a guess: every "At risk" or "Blocked" says why.

/** Collecting evidence this long is slow: a request is answered or followed up twice within about 5 days. */
export const EVIDENCE_SLOW_DAYS = 5;
/** Requests still open this close to the deadline put it at risk: too few days are left to chase them. */
export const DEADLINE_NEAR_DAYS = 3;

export type PaceInput = {
  stage: 'defining_rubric' | 'collecting_evidence' | 'round_1' | 'decision' | 'closed';
  rubricApproved: boolean;
  /** Calendar days since the job entered its stage. */
  daysInStage: number;
  /** The job's evidence requests not yet answered or closed. */
  openRequests: number;
  /** The deadline's day, `YYYY-MM-DD`; null when none is set. */
  deadline: string | null;
};

export type Pace =
  | { pace: 'on_track' }
  | { pace: 'no_deadline' }
  | { pace: 'at_risk'; reason: 'evidence_slow' }
  | { pace: 'at_risk'; reason: 'requests_open'; count: number }
  | { pace: 'blocked'; reason: 'rubric_not_approved' };

// shortcut: unused by the app since My desk's Simple mode (AIV-P1-266) dropped "Jobs by pace"; delete with the
// `monthlyCloseTarget` setting once the owner confirms it leaves the desk, or bring it back to the value dashboard.
/** Where the job stands against its next deadline on `today` (`YYYY-MM-DD`). */
export function paceOf(job: PaceInput, today: string): Pace {
  // Nothing is assessed before the rubric is approved, deadline or not: that is a fact, not a judgement.
  if (job.stage === 'defining_rubric' || !job.rubricApproved) return { pace: 'blocked', reason: 'rubric_not_approved' };
  if (job.deadline === null) return { pace: 'no_deadline' };
  if (job.stage === 'collecting_evidence') {
    if (job.openRequests > 0 && daysBetween(today, job.deadline) <= DEADLINE_NEAR_DAYS)
      return { pace: 'at_risk', reason: 'requests_open', count: job.openRequests };
    if (job.daysInStage >= EVIDENCE_SLOW_DAYS) return { pace: 'at_risk', reason: 'evidence_slow' };
  }
  return { pace: 'on_track' };
}

// The monthly target (AIV-P2-016): what closed is observed, what may close is a projection, never one for the other.

export type MonthlyTarget =
  | { set: false }
  | {
      set: true;
      target: number;
      /** The month, 1 to 12, in the workspace's time zone. */
      month: number;
      closed: MetricValue;
      likely: MetricValue;
      daysLeft: number;
    };

/**
 * The target card on `today` (`YYYY-MM-DD`). `target` 0 is none set: no figure at all. `closedThisMonth` counts jobs
 * closed this month; `likely` the open jobs at the decision stage, whose shortlist is out (the projection's rule).
 * shortcut: unused by the app since AIV-P1-266 dropped the desk's target card; delete with `paceOf` (above) once the
 * owner confirms.
 */
export function monthlyTarget(
  target: number,
  counts: { closedThisMonth: number; likely: number },
  today: string,
): MonthlyTarget {
  if (target <= 0) return { set: false };
  const [year, month, day] = today.split('-').map(Number) as [number, number, number];
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    set: true,
    target,
    month,
    closed: { basis: 'observed', value: counts.closedThisMonth },
    likely: { basis: 'projection', value: counts.likely },
    daysLeft: daysInMonth - day,
  };
}
