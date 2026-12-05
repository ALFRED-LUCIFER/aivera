import type { FirstPass, JobFirstPasses, NextStep, RestsOn } from '@credalent/assessment';
import type { NewApplication, Source } from '@credalent/intake';

// AIV-P1-021: the Inbox. New applications not yet assessed, one row per person, strongest first pass first. The first
// pass orders attention; nobody is rejected or hidden (AGENTS.md 1.5).

export const VIEWS = ['worth', 'needsEvidence', 'needsLook', 'severalJobs', 'submitted', 'everyone'] as const;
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
  /** The job shown, the best fit: their strongest first pass among jobs with an approved scoring guide, ties to the
   * latest arrival (AIV-P1-022). */
  jobId: string;
  jobTitle: string;
  /** How many of the workspace's jobs they have a new application on. */
  jobs: number;
  /** In several jobs, every application came with a CV and all of them are the same CV (AIV-P1-022). */
  sameCv: boolean;
  /** The application on the job shown (the best fit), and every new application of theirs (AIV-P1-023). */
  applicationId: string;
  applicationIds: string[];
  firstPass: RowFirstPass;
  /** Their latest submission to a client on any of those jobs, or null: "Already submitted, 3 Nov". */
  submittedAt: Date | null;
  /** Their latest arrival, the tie-break after the first pass. */
  latest: Date;
  /** A CV of theirs could not be read automatically, or failed: a person reads it (AIV-P1-267). */
  needsLook: boolean;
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
  /** The people whose CV for this job a person must read (unreadable or failed); absent: none. */
  needsLook?: ReadonlySet<string>;
};

// Within 6 days a weekday names one day unambiguously ("since Friday"); older, the date does.
const WEEKDAY_WINDOW_MS = 6 * 24 * 60 * 60 * 1000;

const backed = (row: Pick<InboxRow, 'firstPass'>) => (row.firstPass.status === 'done' ? row.firstPass.backed : -1);
// A job still waiting for its scoring guide ranks below one whose first pass is merely not run yet: best fit is only
// among jobs with an approved guide.
const rank = (row: InboxRow) => (row.firstPass.status === 'awaiting_rubric' ? -2 : backed(row));
const stronger = (a: InboxRow, b: InboxRow) =>
  rank(b) - rank(a) || b.latest.getTime() - a.latest.getTime() || a.personId.localeCompare(b.personId);
const latestOf = (dates: (Date | null)[]) => {
  const times = dates.filter((d) => d !== null).map((d) => d.getTime());
  return times.length > 0 ? new Date(Math.max(...times)) : null;
};

// Every application carries a CV hash, and there is only one hash among them all.
const sameCv = (applications: NewApplication[]) => {
  const hashes = applications.map((a) => new Set(a.arrivals.flatMap((r) => (r.cvHash ? [r.cvHash] : []))));
  return hashes.every((h) => h.size > 0) && new Set(hashes.flatMap((h) => [...h])).size === 1;
};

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
        sameCv: false,
        applicationId: application.applicationId,
        applicationIds: [],
        firstPass: shown(job.firstPasses, application.personId),
        submittedAt: null,
        latest: new Date(Math.max(...application.arrivals.map((a) => a.receivedAt.getTime()))),
        needsLook: job.needsLook?.has(application.personId) ?? false,
      };
      byPerson.set(application.personId, [...(byPerson.get(application.personId) ?? []), { row, application }]);
    }
  const rows = [...byPerson.values()]
    .map((entries) => {
      const best = entries.map((e) => e.row).toSorted(stronger)[0] as InboxRow;
      const arrivals = entries
        .flatMap((e) => e.application.arrivals)
        .toSorted((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
      const submittedAt = latestOf(entries.map((e) => e.application.submittedToClientAt));
      // Submitted to a client on any job, even after the first pass ran: check before a second submission.
      // shortcut: a submitted person with no first pass yet gets the flag but no next step; give the row a "Check before
      // acting" step of its own if pilot recruiters act on such rows.
      const firstPass: RowFirstPass =
        submittedAt && best.firstPass.status === 'done'
          ? { ...best.firstPass, nextStep: 'check_before_acting' }
          : best.firstPass;
      return {
        ...best,
        sources: [...new Set(arrivals.map((a) => a.source))],
        jobs: entries.length,
        sameCv: entries.length > 1 && sameCv(entries.map((e) => e.application)),
        applicationIds: entries.map((e) => e.application.applicationId),
        firstPass,
        submittedAt,
        latest: new Date(Math.max(...entries.map((e) => e.row.latest.getTime()))),
        needsLook: entries.some((e) => e.row.needsLook),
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
    case 'needsLook':
      return data.rows.filter((row) => row.needsLook);
    case 'severalJobs':
      return data.rows.filter((row) => row.jobs > 1);
    case 'submitted':
      return data.rows.filter((row) => row.submittedAt !== null);
    case 'everyone':
      return data.rows;
  }
}

/** A view from the URL; anything else is "Everyone", the artboard's default. */
export const parseView = (value: string | null): View =>
  (VIEWS as readonly string[]).includes(value ?? '') ? (value as View) : 'everyone';
