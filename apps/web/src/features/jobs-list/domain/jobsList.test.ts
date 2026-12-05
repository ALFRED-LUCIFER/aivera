import { describe, expect, it } from 'vitest';
import {
  filterByClient,
  filterCounts,
  filterJobs,
  jobHref,
  jobProgress,
  parseClient,
  parseFilter,
  rowButton,
  rubricLabel,
  type JobRow,
} from './jobsList.ts';

const row = (title: string, more: Partial<JobRow>): JobRow => ({
  id: title,
  title,
  team: null,
  location: null,
  stage: 'collecting_evidence',
  rubric: { approved: true, latest: 'approved' },
  assessed: 0,
  backed: 0,
  step: null,
  round: null,
  needsYou: 0,
  nextAction: null,
  hiringOwner: null,
  client: null,
  clientId: null,
  ...more,
});

const rows = [
  row('Senior AI Engineer', { stage: 'round_1', nextAction: { kind: 'decide_shortlist' }, needsYou: 5 }),
  row('QA Automation Engineer', { nextAction: { kind: 'chase_evidence', count: 3 }, needsYou: 2 }),
  row('Staff Backend Engineer', { rubric: { approved: true, latest: 'awaiting_approval' } }),
  row('Platform Engineer', {
    stage: 'defining_rubric',
    rubric: { approved: false, latest: 'awaiting_approval' },
    assessed: 0,
    nextAction: { kind: 'rubric_approval_pending' },
  }),
  row('Senior Product Designer', {
    stage: 'defining_rubric',
    rubric: { approved: false, latest: 'draft' },
    assessed: 0,
    nextAction: { kind: 'approve_rubric' },
    needsYou: 1,
  }),
];

describe('Jobs list filters', () => {
  it('count every job, the ones needing the recruiter, and the ones without an approved scoring guide', () => {
    expect(filterCounts(rows)).toEqual({ all: 5, needsAction: 8, rubricNotApproved: 2, closed: 0 });
  });

  it('a closed job is listed only under "Closed" (AIV-P1-206)', () => {
    const closed = row('Data Engineer', {
      stage: 'closed',
      rubric: { approved: false, latest: 'draft' },
      nextAction: { kind: 'approve_rubric' },
      needsYou: 1,
    });
    const withClosed = [...rows, closed];
    expect(filterCounts(withClosed)).toEqual({ all: 5, needsAction: 8, rubricNotApproved: 2, closed: 1 });
    expect(filterJobs(withClosed, 'closed')).toEqual([closed]);
  });

  it('"Needs your action" lists the jobs My desk holds cards for, and counts the cards (AIV-P1-283)', () => {
    expect(filterJobs(rows, 'needsAction').map((r) => r.title)).toEqual([
      'Senior AI Engineer',
      'QA Automation Engineer',
      'Senior Product Designer',
    ]);
  });

  it('"Scoring guide not approved" lists only jobs with no version in force', () => {
    expect(filterJobs(rows, 'rubricNotApproved').map((r) => r.title)).toEqual([
      'Platform Engineer',
      'Senior Product Designer',
    ]);
  });

  it('an unknown filter in the URL reads as "All"', () => {
    expect(parseFilter('rubricNotApproved')).toBe('rubricNotApproved');
    expect(parseFilter('anything')).toBe('all');
    expect(parseFilter(null)).toBe('all');
  });
});

describe('Rubric label and job link', () => {
  it.each([
    [{ approved: true, latest: 'awaiting_approval' }, 'approved'],
    // Scenario: Send version 1 for approval from Add a job (AIV-P1-014): sent, it still reads "Draft, needs approval".
    [{ approved: false, latest: 'awaiting_approval' }, 'draft'],
    [{ approved: false, latest: 'returned' }, 'returned'],
    [{ approved: false, latest: 'draft' }, 'draft'],
    [{ approved: false, latest: null }, 'draft'],
  ] as const)('%j reads %s', (rubric, label) => {
    expect(rubricLabel(rubric)).toBe(label);
  });

  it('opens the scoring guide until one is approved, then the ranked candidates', () => {
    expect(jobHref({ id: 'j1', rubric: { approved: false, latest: 'draft' } })).toBe('/app/jobs/j1/rubric');
    expect(jobHref({ id: 'j1', rubric: { approved: true, latest: 'approved' } })).toBe('/app/jobs/j1/candidates');
  });
});

describe('AIV-P1-056: the agency client filter', () => {
  const agency = [
    row('A', { client: 'Falcon Pay', clientId: 'c-falcon' }),
    row('B', { client: 'Dune Logistics', clientId: 'c-dune' }),
    row('C', {}),
  ];
  const clients = [
    { id: 'c-dune', name: 'Dune Logistics' },
    { id: 'c-falcon', name: 'Falcon Pay' },
  ];
  it('filters to a client by its id; no id is every job', () => {
    expect(filterByClient(agency, 'c-falcon').map((r) => r.title)).toEqual(['A']);
    expect(filterByClient(agency, '')).toHaveLength(3);
  });

  // AIV-P1-165 "The client filter survives reload": the URL carries the opaque id, never the name.
  it('reads the client from the URL only when it is an id of one of the workspace clients', () => {
    expect(parseClient('c-falcon', clients)).toBe('c-falcon');
    expect(parseClient('Falcon Pay', clients)).toBe('');
    expect(parseClient(null, clients)).toBe('');
    expect(parseClient('c-falcon', null)).toBe('');
  });
});

describe('AIV-P1-165: the row button', () => {
  it.each([
    [{ rubric: { approved: false, latest: 'draft' }, nextAction: { kind: 'approve_rubric' } }, 'rubric'],
    [{ rubric: { approved: true, latest: 'approved' }, nextAction: null }, 'import'],
    [
      { rubric: { approved: false, latest: 'awaiting_approval' }, nextAction: { kind: 'rubric_approval_pending' } },
      null,
    ],
    [{ rubric: { approved: true, latest: 'approved' }, nextAction: { kind: 'chase_evidence', count: 2 } }, null],
  ] as const)('%j -> %s', (job, page) => {
    expect(rowButton(job)).toBe(page);
  });
});

// AIV-P1-283 "Stage follows the job": the job header's current step and counts, from the same facts.
describe('jobProgress', () => {
  const facts = { imported: 21, assessed: 11, backed: 3, round: null, packReady: false, decided: false };

  it('an approved rubric and 11 of 21 assessed: Interviews is the current step, not the scoring guide', () => {
    expect(jobProgress(true, facts, 5)).toEqual({
      assessed: 11,
      backed: 3,
      step: 'interviews',
      round: null,
      needsYou: 5,
    });
  });

  it('a draft scoring guide: the scoring guide is the current step', () => {
    expect(jobProgress(false, { ...facts, assessed: 0, backed: 0 }, 0).step).toBe('rubric');
  });

  it("Round 1's only scorecard in: Decision is the current step, and the round names the Interviews step", () => {
    const round = { n: 1, name: null, submitted: 1, done: true };
    expect(jobProgress(true, { ...facts, round }, 0)).toMatchObject({
      step: 'pack',
      round: { n: 1, name: null },
    });
  });
});
