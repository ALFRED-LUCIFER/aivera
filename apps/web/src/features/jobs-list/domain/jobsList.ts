import type { DeskJob, RubricState } from '@credalent/jobs';
import { currentStep, type JobFacts, type JobPage } from '@/features/job-header/domain/jobHeader.ts';

/** Where a job stands and what waits on the member (AIV-P1-283): the same facts and step as the job header's. */
export type JobProgress = {
  /** Candidates assessed on the approved rubric version; 0 before one is approved (AIV-P1-099). */
  assessed: number;
  /** Of those, the candidates with at least one competency backed by evidence: "Evidence found". */
  backed: number;
  /** The job header's current step (`currentStep`); null once every step it can take is done. */
  step: JobPage | null;
  /** The job's latest interview round, which names the Interviews step ("Round 1"); null with no interview. */
  round: { n: number; name: string | null } | null;
  /** The items My desk lists for this job as waiting on the member (`needsYouFor`). */
  needsYou: number;
};

/** A Jobs list row as the page hands it to the browser: plain data, only what the table shows. */
export type JobRow = Pick<DeskJob, 'id' | 'title' | 'team' | 'location' | 'stage' | 'rubric' | 'nextAction'> &
  JobProgress & {
    hiringOwner: string | null;
    /** The agency client's name; null for the team's own job (AIV-P1-056). */
    client: string | null;
    /** That client's opaque id, which the filter and its URL use; null with `client`. */
    clientId: string | null;
  };

/** A job's progress from the facts the job header reads (`loadJobFacts`), so the two never disagree (AIV-P1-283). */
export const jobProgress = (
  approved: boolean,
  facts: Omit<JobFacts, 'approved'> & { backed: number },
  needsYou: number,
): JobProgress => ({
  assessed: facts.assessed,
  backed: facts.backed,
  step: currentStep({ ...facts, approved }),
  round: facts.round && { n: facts.round.n, name: facts.round.name },
  needsYou,
});

export const toJobRow = (
  job: DeskJob,
  progress: JobProgress,
  hiringOwner: string | null,
  client: string | null,
): JobRow => ({
  id: job.id,
  title: job.title,
  team: job.team,
  location: job.location,
  stage: job.stage,
  rubric: job.rubric,
  ...progress,
  nextAction: job.nextAction,
  hiringOwner,
  client,
  clientId: client === null ? null : job.clientId,
});

export const JOB_FILTERS = ['all', 'needsAction', 'rubricNotApproved', 'closed'] as const;
export type JobFilter = (typeof JOB_FILTERS)[number];

export const parseFilter = (value: string | null): JobFilter => JOB_FILTERS.find((filter) => filter === value) ?? 'all';

// What My desk lists as waiting on the member for the job (AIV-P1-283): a rubric with the hiring owner is not.
const needsYourAction = (row: JobRow) => row.needsYou > 0;

// A closed job is listed only under "Closed" (AIV-P1-206); its pages stay readable.
const open = (row: JobRow) => row.stage !== 'closed';

const matches: Record<JobFilter, (row: JobRow) => boolean> = {
  all: open,
  needsAction: (row) => open(row) && needsYourAction(row),
  rubricNotApproved: (row) => open(row) && !row.rubric.approved,
  closed: (row) => !open(row),
};

export const filterJobs = (rows: JobRow[], filter: JobFilter) => rows.filter(matches[filter]);

/** A client the agency's filter offers. The id is what the URL carries, never the name (AIV-P1-165). */
export type ClientOption = { id: string; name: string };

/** The `?client=` value when it is one of the workspace's clients, else '' (every job). */
export const parseClient = (value: string | null, clients: readonly ClientOption[] | null) =>
  clients?.find((client) => client.id === value)?.id ?? '';

/** The agency's client filter, by client id; '' is every job. */
export const filterByClient = (rows: JobRow[], clientId: string) =>
  clientId ? rows.filter((row) => row.clientId === clientId) : rows;

/**
 * The row's one button for an admin or recruiter (AIV-P1-165): where the job's next action is done. A rubric to approve
 * opens the rubric; an approved job with nothing else known to do takes CVs. Null: the next action is read, not done here.
 */
export const rowButton = (row: Pick<JobRow, 'rubric' | 'nextAction'>): 'rubric' | 'import' | null =>
  row.nextAction?.kind === 'approve_rubric'
    ? 'rubric'
    : row.nextAction === null && row.rubric.approved
      ? 'import'
      : null;

/**
 * Each filter's count of jobs, but "Needs your action", which counts the items waiting on the member, as My desk does
 * for those jobs (AIV-P1-283).
 */
export const filterCounts = (rows: JobRow[]) =>
  Object.fromEntries(
    JOB_FILTERS.map((filter) => {
      const listed = filterJobs(rows, filter);
      return [filter, filter === 'needsAction' ? listed.reduce((n, row) => n + row.needsYou, 0) : listed.length];
    }),
  ) as Record<JobFilter, number>;

/**
 * An approved version in force reads "Approved"; a returned one "Returned, needs changes"; any other, sent or not, "Draft,
 * needs approval" (AIV-P1-014, RoleNew artboard), and the next action column says whether it is with the hiring owner.
 */
export const rubricLabel = ({ approved, latest }: RubricState) =>
  approved ? 'approved' : latest === 'returned' ? latest : 'draft';

/** A job without an approved rubric opens on its rubric; with one, on its ranked candidates (docs/01-design/screens.md). */
export const jobHref = (row: Pick<JobRow, 'id' | 'rubric'>) =>
  `/app/jobs/${row.id}/${row.rubric.approved ? 'candidates' : 'rubric'}`;
