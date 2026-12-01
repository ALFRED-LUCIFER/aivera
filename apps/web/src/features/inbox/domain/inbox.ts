import type { FirstPass, JobFirstPasses, NextStep, RestsOn } from '@credalent/assessment';
import type { NewApplication, Source } from '@credalent/intake';

// AIV-P1-021: the Inbox. New applications not yet assessed, one row per person, strongest first pass first. The first
// pass orders attention; nobody is rejected or hidden (AGENTS.md 1.5).

export const VIEWS = ['worth', 'needsEvidence', 'severalJobs', 'submitted', 'everyone'] as const;
export type View = (typeof VIEWS)[number];

/** "Show more" adds this many rows. */
export const PAGE_SIZE = 25;

/** A first pass as a row shows it, or why there is none yet. */
export type RowFirstPass =
  | { status: 'done'; backed: number; of: number; nextStep: NextStep; restsOn: RestsOn }
  | { status: 'awaiting_rubric' | 'pending' };

export type InboxRow = {
  personId: string;
  name: string | null;
  /** Every way they arrived, first arrival first, each once. */
  sources: Source[];
  /** The job shown: their strongest first pass, ties to the latest arrival. */
  jobId: string;
  jobTitle: string;
  /** How many of the workspace's jobs they have a new application on. */
  jobs: number;
  firstPass: RowFirstPass;
  submitted: boolean;
  /** Their latest arrival, the tie-break after the first pass. */
  latest: Date;
};

export type InboxData = {
  rows: InboxRow[];
  /** "Worth your time today", in row order: the assessment contract's `worthYourTime`. */
  worth: string[];
  lead: { arrivals: number; since: Date | null; sinceThisWeek: boolean; sources: number; several: number };
};

/** What the page loads per job: its new applications and their first passes. */
export type InboxJob = {
  id: string;
  title: string;
  applications: NewApplication[];
  firstPasses: JobFirstPasses;
};

// Within 6 days a weekday names one day unambiguously ("since Friday"); older, the date does.
const WEEKDAY_WINDOW_MS = 6 * 24 * 60 * 60 * 1000;

const backed = (row: Pick<InboxRow, 'firstPass'>) => (row.firstPass.status === 'done' ? row.firstPass.backed : -1);
const stronger = (a: InboxRow, b: InboxRow) =>
  backed(b) - backed(a) || b.latest.getTime() - a.latest.getTime() || a.personId.localeCompare(b.personId);

const shown = (firstPasses: JobFirstPasses, candidateId: string): RowFirstPass => {
  if (firstPasses.status === 'awaiting_rubric') return { status: 'awaiting_rubric' };
  const found: FirstPass | undefined = firstPasses.firstPasses.find((f) => f.candidateId === candidateId);
  return found
    ? {
        status: 'done',
        backed: found.backed,
        of: found.mustHaves.length,
        nextStep: found.nextStep,
        restsOn: found.restsOn,
      }
    : { status: 'pending' };
};

/**
 * Folds each job's new applications into one row per person, under their strongest first pass, strongest first.
 * `worthYourTime` is the assessment contract's rule, passed in so this stays free of module code.
 */
export function toInbox(
  jobs: readonly InboxJob[],
  worthYourTime: <T extends { backed: number }>(rows: readonly T[]) => T[],
  now: Date,
): InboxData {
  const byPerson = new Map<string, { row: InboxRow; application: NewApplication }[]>();
  for (const job of jobs)
    for (const application of job.applications) {
      // Intake always returns an arrival; the guard keeps the latest-arrival max below off an empty list.
      if (application.arrivals.length === 0) continue;
      const row: InboxRow = {
        personId: application.personId,
        name: application.displayName,
        sources: [],
        jobId: job.id,
        jobTitle: job.title,
        jobs: 0,
        firstPass: shown(job.firstPasses, application.personId),
        submitted: false,
        latest: new Date(Math.max(...application.arrivals.map((a) => a.receivedAt.getTime()))),
      };
      byPerson.set(application.personId, [...(byPerson.get(application.personId) ?? []), { row, application }]);
    }
  const rows = [...byPerson.values()]
    .map((entries) => {
      const best = entries.map((e) => e.row).toSorted(stronger)[0] as InboxRow;
      const arrivals = entries
        .flatMap((e) => e.application.arrivals)
        .toSorted((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
      return {
        ...best,
        sources: [...new Set(arrivals.map((a) => a.source))],
        jobs: entries.length,
        submitted: entries.some((e) => e.application.submittedToClientAt !== null),
        latest: new Date(Math.max(...entries.map((e) => e.row.latest.getTime()))),
      };
    })
    .toSorted(stronger);
  const arrivals = jobs.flatMap((j) => j.applications.flatMap((a) => a.arrivals));
  const since = arrivals.length > 0 ? new Date(Math.min(...arrivals.map((a) => a.receivedAt.getTime()))) : null;
  return {
    rows,
    worth: worthYourTime(rows.map((row) => ({ personId: row.personId, backed: backed(row) }))).map((r) => r.personId),
    lead: {
      arrivals: arrivals.length,
      since,
      sinceThisWeek: since !== null && now.getTime() - since.getTime() < WEEKDAY_WINDOW_MS,
      sources: new Set(arrivals.map((a) => a.source)).size,
      several: rows.filter((row) => row.jobs > 1).length,
    },
  };
}

const asksForEvidence = (row: InboxRow) =>
  row.firstPass.status === 'done' &&
  (row.firstPass.nextStep === 'request_evidence' || row.firstPass.nextStep === 'request_work_sample');

/** The rows a view lists, strongest first pass first. */
export function rowsInView(data: InboxData, view: View): InboxRow[] {
  switch (view) {
    case 'worth': {
      const worth = new Set(data.worth);
      return data.rows.filter((row) => worth.has(row.personId));
    }
    case 'needsEvidence':
      return data.rows.filter(asksForEvidence);
    case 'severalJobs':
      return data.rows.filter((row) => row.jobs > 1);
    case 'submitted':
      return data.rows.filter((row) => row.submitted);
    case 'everyone':
      return data.rows;
  }
}

/** A view from the URL; anything else is "Everyone", the artboard's default. */
export const parseView = (value: string | null): View =>
  (VIEWS as readonly string[]).includes(value ?? '') ? (value as View) : 'everyone';
