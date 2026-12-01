import type { JobHeader, RubricState } from '@credalent/jobs';
import type { OwnerChange } from './hiringOwner.ts';

/**
 * The stages of a job, in order; each is a page under /app/jobs/[jobId] (AIV-P1-011). "Bring in candidates" (AIV-P1-101)
 * is the first of AIV-P1-100's seven-stage strip to ship; that ticket renames and adds the rest.
 */
export const JOB_PAGES = ['description', 'rubric', 'import', 'candidates', 'interviews', 'pack'] as const;
export type JobPage = (typeof JOB_PAGES)[number];

/**
 * The stage a route segment belongs to; a pack's own page (`packs/[packId]`, AIV-P2-010) is under the Decision stage,
 * and an evidence request's preview (`requests/[requestId]`) under Evidence and ranking, so every job page has one.
 */
export const parseJobPage = (segment: string | null): JobPage | null =>
  segment === 'packs'
    ? 'pack'
    : segment === 'requests'
      ? 'candidates'
      : (JOB_PAGES.find((page) => page === segment) ?? null);

export const jobPageHref = (jobId: string, page: JobPage) => `/app/jobs/${jobId}/${page}`;

/**
 * On the rubric page of an approved rubric with nothing newer open, "Add CVs" is the one next step, so the page's one
 * primary button (AIV-P1-165).
 * shortcut: it stays primary beside "Save draft" while that rubric is edited, since edit mode lives in the page and not
 * the header; lift edit mode up if two primaries there confuse a pilot recruiter.
 */
export const addCvsIsNext = (rubric: RubricState, current: JobPage | null) =>
  current === 'rubric' && rubric.approved && rubric.latest === 'approved';

/** A stage's status line as a `jobHeader.status` key and its values. */
export type StageLine =
  | { key: 'saved'; values: { date: Date } }
  | { key: 'approved' | 'draft' | 'awaiting_approval' | 'returned'; values: { version: number } }
  | { key: 'assessed' | 'imported' | 'submitted'; values: { count: number } }
  | { key: 'afterApproval' | 'notStarted' | 'shortlistReady' };

/** The header as the layout hands it to the browser: plain data, only what it shows. */
export type JobHeaderView = {
  jobId: string;
  title: string;
  /**
   * For "Edit job details" (AIV-P1-207), prefilled with the job's fields.
   * shortcut: sent on every job page and to every role; load it with the form if descriptions grow large.
   */
  description: string;
  team: string | null;
  location: string | null;
  /** Listed on Credalent jobs: the edit form says candidates see a change. */
  published: boolean;
  hiringOwner: string | null;
  /** The agency client the job is for; null in-house, and for a reader who may not list clients (AIV-P1-165). */
  client: string | null;
  assessed: number;
  /** The job is closed (AIV-P1-206): the header says so and offers "Reopen job". */
  closed: boolean;
  /** The admin's hiring-owner picker; null for every other role (AIV-P1-097). */
  ownerChange: OwnerChange | null;
  rubric: RubricState;
  stages: { page: JobPage; line: StageLine; done: boolean }[];
};

export function jobHeaderView(
  { job, approved, latest }: JobHeader,
  hiringOwner: string | null,
  assessed: number,
  ownerChange: OwnerChange | null,
  /** The job's applications from every source, intake's count (AIV-P1-101). */
  imported: number,
  /** The job has an undecided decision pack (AIV-P2-011): "Shortlist ready". */
  shortlistReady: boolean,
  client: string | null = null,
  /** The job's submitted scorecards (interviews `completed`, AIV-P1-172): "1 scorecard submitted". */
  submitted = 0,
): JobHeaderView {
  const lines: Record<JobPage, StageLine> = {
    // shortcut: a job is not edited after it is added yet, so "Saved" is when it was added; the job edit ticket adds
    // its own saved time.
    description: { key: 'saved', values: { date: job.createdAt } },
    rubric: approved
      ? { key: 'approved', values: { version: approved.version } }
      : latest && latest.status !== 'superseded'
        ? { key: latest.status, values: { version: latest.version } }
        : { key: 'notStarted' },
    // People can be added before the rubric is approved; they are assessed once it is.
    import: imported === 0 ? { key: 'notStarted' } : { key: 'imported', values: { count: imported } },
    // Nothing is assessed before the rubric is approved (by a recruiter, or the hiring owner it was sent to).
    candidates: !approved
      ? { key: 'afterApproval' }
      : assessed === 0
        ? { key: 'notStarted' }
        : { key: 'assessed', values: { count: assessed } },
    interviews: submitted === 0 ? { key: 'notStarted' } : { key: 'submitted', values: { count: submitted } },
    pack: shortlistReady ? { key: 'shortlistReady' } : { key: 'notStarted' },
  };
  return {
    jobId: job.id,
    title: job.title,
    description: job.description,
    team: job.team,
    location: job.location,
    published: job.published,
    hiringOwner,
    client,
    assessed,
    closed: job.stage === 'closed',
    ownerChange,
    rubric: { approved: approved !== null, latest: latest?.status ?? null },
    // A step is done once its line reports something (AIV-P1-172 "Done steps are ticked"): the description always,
    // the scoring guide once a version is approved, people in, one assessed, one scorecard submitted, a pack ready.
    stages: JOB_PAGES.map((page) => ({
      page,
      line: lines[page],
      done: {
        description: true,
        rubric: approved !== null,
        import: imported > 0,
        candidates: approved !== null && assessed > 0,
        interviews: submitted > 0,
        pack: shortlistReady,
      }[page],
    })),
  };
}
