import type { CvStatusView } from '@credalent/evidence';
import type { JobProgress } from '@/features/mcp/domain/progress.ts';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import { matchPercent, scored, suggestionCounts, topPick, type Suggestion } from '@/features/ranking/domain/simple.ts';

// Add CVs in Simple mode (AIV-P1-267, board S.2): where the job's CVs stand, from the job progress counts (AIV-P1-246)
// and the ranking's rows, with Simple mode's match and suggestion rules (AIV-P1-263). Pure: times come in as data.

const JUST_SCORED = 5;

/** An observed duration in its largest whole unit up to days: "3 minutes", "2 hours", "4 days". */
export type Took = { unit: 'minute' | 'hour' | 'day'; value: number };

export type AddCvsView = {
  /** `waiting`: CVs are in, and scoring starts once the scoring guide is approved. */
  stage: 'empty' | 'waiting' | 'reading' | 'done';
  awaitingRubric: boolean;
  /** The approved scoring guide's skill count; null before one is approved. */
  skills: number | null;
  received: number;
  assessed: number;
  /** Assessed of received, never 100 while a CV is still being assessed. */
  percentDone: number;
  /** Could not be read automatically, or failed: a person handles them; they are in no bucket. */
  needLook: number;
  /** The latest assessed first, by their match (the backed score only). */
  justScored: { id: string; name: string | null; match: number }[];
  done: {
    /** From the first CV received to the last assessment; null with nothing assessed. */
    took: Took | null;
    buckets: Record<Suggestion, number>;
    /** The top pick (strictly ahead of #2), else null: a tie names nobody. */
    best: { name: string | null; match: number } | null;
  } | null;
  /**
   * The newest save of CVs (AIV-P1-284), null with none: its people, the CVs merged into one of them in the save, and
   * how many may be people already in this workspace (the results page's "Possible duplicate of", same rule).
   */
  batch: BatchSummary | null;
};

export type BatchSummary = { people: number; merged: number; matched: number };

/** The save's summary from its CV count, its people and their duplicate reports; a match never merges anything. */
export function batchSummary(
  batch: { cvs: number; personIds: readonly string[] },
  reports: readonly { possible: readonly unknown[] }[],
): BatchSummary {
  const people = batch.personIds.length;
  return {
    people,
    merged: Math.max(0, batch.cvs - people),
    matched: reports.filter((r) => r.possible.length > 0).length,
  };
}

const MINUTE = 60_000;
// A CV's read is queued when its application arrives; past this, an applicant with no CV on record has none coming.
// shortcut: an arrival whose CV source the worker has not written within 10 minutes (worker down or a backlog) counts as
// having no CV, so the page reads "Done" early; count from intake's file_ids when that happens on a pilot.
const SETTLE_MS = 10 * MINUTE;

/**
 * Applicants not assessed who have had no CV on record for a while after arriving (a sheet row without a CV link):
 * nothing is being read for them, so they do not hold the page on "Reading". Counted once per person.
 */
export function withoutCv(
  applicants: readonly { personId: string; receivedAt: Date }[],
  statuses: readonly Pick<CvStatusView, 'candidateId' | 'cv' | 'mappingFailed'>[],
  assessed: ReadonlySet<string>,
  now: Date,
): number {
  const recorded = new Set(statuses.filter((s) => s.cv || s.mappingFailed).map((s) => s.candidateId));
  const latest = new Map<string, number>();
  for (const { personId, receivedAt } of applicants)
    latest.set(personId, Math.max(latest.get(personId) ?? 0, receivedAt.getTime()));
  return [...latest].filter(([id, at]) => !assessed.has(id) && !recorded.has(id) && now.getTime() - at >= SETTLE_MS)
    .length;
}

/** Whole minutes below two hours, whole hours below two days, then days; at least one minute. */
export function took(from: Date, to: Date): Took {
  const ms = Math.max(0, to.getTime() - from.getTime());
  const minutes = Math.max(1, Math.round(ms / MINUTE));
  if (minutes < 120) return { unit: 'minute', value: minutes };
  const hours = Math.round(ms / (60 * MINUTE));
  return hours < 48 ? { unit: 'hour', value: hours } : { unit: 'day', value: Math.round(ms / (24 * 60 * MINUTE)) };
}

/**
 * The page's view. `rows` are the job's applicants in rank order (`toCandidateRows`), `receivedAt` when each
 * application arrived, `progress` the job progress counts with `assessed` the ranking's scored rows and `withoutCv`
 * the applicants nothing is being read for.
 */
// shortcut: "the batch" is every CV on the job, so a job that took CVs over days reads "in 4 days"; keep the time of each
// save's batch if recruiters add CVs to one job in several rounds.
export function addCvsView(
  rows: readonly CandidateRow[],
  receivedAt: readonly Date[],
  progress: Pick<JobProgress, 'received' | 'assessed' | 'unreadable' | 'failed' | 'stillAssessing'> & {
    withoutCv: number;
  },
  { awaitingRubric, skills }: { awaitingRubric: boolean; skills: number | null },
): Omit<AddCvsView, 'batch'> {
  const ranked = scored(rows);
  const { received, assessed } = progress;
  const working = progress.stillAssessing - progress.withoutCv;
  const stage = received === 0 ? 'empty' : awaitingRubric ? 'waiting' : working > 0 ? 'reading' : ('done' as const);
  const percent = received === 0 ? 0 : Math.round((100 * assessed) / received);
  const latest = ranked.toSorted((a, b) => b.score.assessedAt.getTime() - a.score.assessedAt.getTime());
  const first = receivedAt.reduce<Date | null>((min, at) => (min && min <= at ? min : at), null);
  const last = latest[0]?.score.assessedAt;
  const pick = ranked.find((row) => row.personId === topPick(rows));
  return {
    stage,
    awaitingRubric,
    skills,
    received,
    assessed,
    percentDone: working > 0 ? Math.min(99, percent) : Math.min(100, percent),
    needLook: progress.unreadable + progress.failed,
    justScored: latest
      .slice(0, JUST_SCORED)
      .map((row) => ({ id: row.id, name: row.name, match: matchPercent(row.score) })),
    done:
      stage === 'done'
        ? {
            took: first && last ? took(first, last) : null,
            buckets: suggestionCounts(rows),
            best: pick ? { name: pick.name, match: matchPercent(pick.score) } : null,
          }
        : null,
  };
}
