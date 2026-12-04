import type { JobHeader, NextDeadline, RubricState } from '@credalent/jobs';
import type { OwnerChange } from './hiringOwner.ts';

/** The seven stages of a job, in order; each is a page under /app/jobs/[jobId] (AIV-P1-011, AIV-P1-100). */
export const JOB_PAGES = ['rubric', 'import', 'evidence', 'candidates', 'calibrate', 'interviews', 'pack'] as const;
export type JobPage = (typeof JOB_PAGES)[number];

/**
 * The stage a route segment belongs to, so every job page has one: a pack's own page (`packs/[packId]`, AIV-P2-010) is
 * under Decision, an evidence request's preview (`requests/[requestId]`) under Evidence, and the job description, linked
 * from the rubric page (AIV-P1-100), under Job and scoring guide.
 */
const SEGMENT_STAGE = new Map<string | null, JobPage>([
  ['packs', 'pack'],
  ['requests', 'evidence'],
  ['description', 'rubric'],
]);
export const parseJobPage = (segment: string | null): JobPage | null =>
  SEGMENT_STAGE.get(segment) ?? JOB_PAGES.find((page) => page === segment) ?? null;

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
  | { key: 'approved' | 'draft' | 'awaiting_approval' | 'returned'; values: { version: number } }
  | { key: 'assessed' | 'imported' | 'submitted' | 'ranked' | 'topReady'; values: { count: number } }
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
  /** Set from "Edit job details" (AIV-P2-018); null when none is set. */
  nextDeadline: NextDeadline | null;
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

const TOP = 10;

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
  // Nothing is assessed, ranked or calibrated before the rubric is approved (by a recruiter, or the hiring owner it was
  // sent to); people can be brought in before.
  const afterApproval = (line: StageLine): StageLine => (approved ? line : { key: 'afterApproval' });
  const lines: Record<JobPage, StageLine> = {
    rubric: approved
      ? { key: 'approved', values: { version: approved.version } }
      : latest && latest.status !== 'superseded'
        ? { key: latest.status, values: { version: latest.version } }
        : { key: 'notStarted' },
    // People can be added before the rubric is approved; they are assessed once it is.
    import: imported === 0 ? { key: 'notStarted' } : { key: 'imported', values: { count: imported } },
    evidence: afterApproval(assessed === 0 ? { key: 'notStarted' } : { key: 'assessed', values: { count: assessed } }),
    // The ranking orders the assessed: "Top 10 ready" once there are ten to compare (Candidates artboard).
    candidates: afterApproval(
      assessed === 0
        ? { key: 'notStarted' }
        : assessed < TOP
          ? { key: 'ranked', values: { count: assessed } }
          : { key: 'topReady', values: { count: TOP } },
    ),
    // AIV-P2-070 reports "4 of 6 agreed".
    calibrate: afterApproval({ key: 'notStarted' }),
    interviews: submitted === 0 ? { key: 'notStarted' } : { key: 'submitted', values: { count: submitted } },
    pack: shortlistReady ? { key: 'shortlistReady' } : { key: 'notStarted' },
  };
  return {
    jobId: job.id,
    title: job.title,
    description: job.description,
    team: job.team,
    location: job.location,
    nextDeadline: job.nextDeadline,
    published: job.published,
    hiringOwner,
    client,
    assessed,
    closed: job.stage === 'closed',
    ownerChange,
    rubric: { approved: approved !== null, latest: latest?.status ?? null },
    // A step is done once its line reports something (AIV-P1-172 "Done steps are ticked"): the scoring guide once a
    // version is approved, people in, one assessed (Evidence and Ranking), one scorecard submitted, a pack ready.
    stages: JOB_PAGES.map((page) => ({
      page,
      line: lines[page],
      done: {
        rubric: approved !== null,
        import: imported > 0,
        evidence: approved !== null && assessed > 0,
        candidates: approved !== null && assessed > 0,
        calibrate: false,
        interviews: submitted > 0,
        pack: shortlistReady,
      }[page],
    })),
  };
}
