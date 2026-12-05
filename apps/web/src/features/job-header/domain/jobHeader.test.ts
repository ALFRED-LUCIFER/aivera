import type { Job, JobHeader, RubricVersion } from '@credalent/jobs';
import { describe, expect, it } from 'vitest';
import {
  addCvsIsNext,
  currentStep,
  jobHeaderView,
  jobSteps,
  latestRound,
  parseJobPage,
  type JobFacts,
} from './jobHeader.ts';

const job = { id: 'j1', title: 'Senior AI Engineer', team: 'Engineering', location: 'DIFC, Dubai' } as Job;
const version = (n: number, status: RubricVersion['status']) => ({ version: n, status }) as RubricVersion;
const header = (more: Partial<JobHeader>): JobHeader => ({
  job,
  approved: null,
  latest: null,
  publicSlug: null,
  ...more,
});
const none: Omit<JobFacts, 'approved'> = {
  imported: 0,
  assessed: 0,
  round: null,
  packReady: false,
  decided: false,
};
const view = (h: JobHeader, facts: Partial<JobFacts> = {}, client: string | null = null) =>
  jobHeaderView(h, null, null, client, { ...none, ...facts });
/** [count, waits] per step. */
const steps = (h: JobHeader, assessed = 0, imported = 0) =>
  Object.fromEntries(view(h, { assessed, imported }).stages.map((s) => [s.page, [s.count, s.waits]]));
const doneSteps = (v: ReturnType<typeof view>) => v.stages.filter((s) => s.state === 'done').map((s) => s.page);

describe('Job header steps (AIV-P1-011, AIV-P1-100, AIV-P1-255)', () => {
  it('Senior AI Engineer, version 2 approved, 212 imported and 64 assessed: seven steps in order with their counts', () => {
    const v = jobHeaderView(
      header({ approved: version(2, 'approved'), latest: version(2, 'approved') }),
      'Head of Engineering',
      null,
      null,
      { ...none, assessed: 64, imported: 212 },
    );
    expect(v).toMatchObject({ hiringOwner: 'Head of Engineering', assessed: 64, rubric: { approved: true } });
    // Only Candidates, Evidence and Interviews carry a count; the scoring guide's version is the header chip's.
    expect(v.stages.map((s) => [s.page, s.count, s.state])).toEqual([
      ['rubric', 0, 'done'],
      ['import', 212, 'done'],
      ['evidence', 64, 'done'],
      ['candidates', 0, 'done'],
      ['calibrate', 0, 'blocked'],
      ['interviews', 0, 'current'],
      ['pack', 0, 'notStarted'],
    ]);
  });

  // The Gherkin "Stage lines before and while candidates arrive".
  it.each([
    ['a draft rubric and no applications', null, 0, 0],
    ['a draft rubric, 3 applications', null, 3, 0],
    ['approved, 3 applications, 0 scored', 1, 3, 0],
    ['approved, 40 applications, 6 scored', 1, 40, 6],
  ] as const)('%s', (_, approvedVersion, imported, assessed) => {
    const h = approvedVersion
      ? header({ approved: version(approvedVersion, 'approved') })
      : header({ latest: version(1, 'draft') });
    const waits = !approvedVersion;
    // People can be brought in before approval; nothing is assessed or ranked until then. Calibrate is blocked.
    expect(steps(h, assessed, imported)).toEqual({
      rubric: [0, false],
      import: [imported, false],
      evidence: [assessed, waits],
      candidates: [0, waits],
      calibrate: [0, false],
      interviews: [0, false],
      pack: [0, false],
    });
  });

  it('an approved version stays in force while a newer one waits for approval: nothing waits', () => {
    const h = header({ approved: version(2, 'approved'), latest: version(3, 'awaiting_approval') });
    expect(steps(h)).toMatchObject({ evidence: [0, false], candidates: [0, false] });
    expect(view(h).rubric).toEqual({ approved: true, latest: 'awaiting_approval' });
  });

  it('a draft rubric: the scoring guide is current, evidence and ranking start after approval', () => {
    const v = view(header({ latest: version(1, 'draft') }));
    expect(v.rubric).toEqual({ approved: false, latest: 'draft' });
    expect(v.stages.filter((s) => s.waits).map((s) => s.page)).toEqual(['evidence', 'candidates']);
    expect(v.stages.map((s) => s.state)).toEqual([
      'current',
      'notStarted',
      'notStarted',
      'notStarted',
      'blocked',
      'notStarted',
      'notStarted',
    ]);
  });

  it('people assessed before the scoring guide lost its approval are not counted, nor tick Evidence or Ranking', () => {
    expect(steps(header({ latest: version(1, 'draft') }), 3, 3).evidence).toEqual([0, true]);
    expect(doneSteps(view(header({ latest: version(1, 'draft') }), { assessed: 3, imported: 3 }))).toEqual(['import']);
  });

  it("the Interviews step is named after the latest round and counts that round's submitted scorecards", () => {
    const v = view(header({ approved: version(1, 'approved') }), {
      round: { n: 1, name: 'Round 1', submitted: 1, done: true },
    });
    expect(v.stages[5]).toEqual({
      page: 'interviews',
      count: 1,
      state: 'done',
      waits: false,
      round: { n: 1, name: 'Round 1' },
    });
  });

  it('AIV-P1-165: an agency job carries its client for "Client: Falcon Pay"; in-house there is none', () => {
    expect(view(header({}), {}, 'Falcon Pay').client).toBe('Falcon Pay');
    expect(view(header({})).client).toBeNull();
  });

  it('only the stage segments are a current page', () => {
    expect(parseJobPage('import')).toBe('import');
    expect(parseJobPage('rubric')).toBe('rubric');
    expect(parseJobPage('evidence')).toBe('evidence');
    expect(parseJobPage('calibrate')).toBe('calibrate');
    // The job description is linked from the rubric page (AIV-P1-100).
    expect(parseJobPage('description')).toBe('rubric');
    // A pack's own page sits under the Decision stage (AIV-P2-010).
    expect(parseJobPage('packs')).toBe('pack');
    // An evidence request's preview sits under Evidence (AIV-P1-172, AIV-P1-100).
    expect(parseJobPage('requests')).toBe('evidence');
    expect(parseJobPage('settings')).toBeNull();
    expect(parseJobPage('constructor')).toBeNull();
    expect(parseJobPage(null)).toBeNull();
  });
});

const facts = (more: Partial<JobFacts>): JobFacts => ({ ...none, approved: true, ...more });
const round1 = (done: boolean) => ({ n: 1, name: 'Round 1', submitted: 1, done });
const interview = (round: number, status: string) => ({ round, roundName: `Round ${round}`, status });

// AIV-P1-279: "The stepper follows the job".
describe('jobSteps', () => {
  const assessed = { imported: 20, assessed: 20 };

  it.each([
    ['a draft rubric', { approved: false }, 'rubric', 'current'],
    ['its rubric approved and no candidates', {}, 'rubric', 'done'],
    ['its rubric approved and no candidates', {}, 'import', 'current'],
    ['candidates in, none assessed', { imported: 20 }, 'evidence', 'current'],
    ['20 candidates assessed', assessed, 'candidates', 'done'],
    ['20 candidates assessed', assessed, 'calibrate', 'blocked'],
    ['20 candidates assessed', assessed, 'interviews', 'current'],
    ["Round 1's scorecard to come", { ...assessed, round: round1(false) }, 'interviews', 'current'],
    ["Round 1's only scorecard submitted and no Round 2", { ...assessed, round: round1(true) }, 'interviews', 'done'],
    ["Round 1's only scorecard submitted and no Round 2", { ...assessed, round: round1(true) }, 'pack', 'current'],
    ['its pack shared and no decision recorded', { ...assessed, packReady: true }, 'pack', 'current'],
    ['decisions recorded for every pack member', { ...assessed, decided: true }, 'pack', 'done'],
    // Done never reverses: another decision on the pack, or a new pack, leaves it done.
    ['a decided pack and a newer one ready', { ...assessed, decided: true, packReady: true }, 'pack', 'done'],
  ] as const)('the job has %s: %s is %s', (_, more, step, state) => {
    expect(jobSteps(facts(more))[step]).toBe(state);
  });

  it('a pack waiting for decisions before any interview: Decision is current, Interviews not started', () => {
    expect(jobSteps(facts({ ...assessed, packReady: true }))).toMatchObject({
      interviews: 'notStarted',
      pack: 'current',
    });
  });

  it('Calibrate is blocked at every stage and never current', () => {
    for (const more of [{ approved: false }, {}, assessed, { ...assessed, decided: true }]) {
      expect(jobSteps(facts(more)).calibrate).toBe('blocked');
    }
  });

  it('a decided pack with no interview: Interviews was skipped, Not started, and no step is current', () => {
    const states = jobSteps(facts({ ...assessed, decided: true }));
    expect(states).toMatchObject({ interviews: 'notStarted', pack: 'done' });
    expect(Object.values(states)).not.toContain('current');
  });

  it('a draft scoring guide with candidates in: the scoring guide is current, not Evidence', () => {
    expect(jobSteps(facts({ approved: false, imported: 3 }))).toMatchObject({
      rubric: 'current',
      evidence: 'notStarted',
    });
  });

  it('Round 2 planned after Round 1: Interviews is current again, with Round 2 and none of its scorecards in', () => {
    const round = { n: 2, name: 'Round 2', submitted: 0, done: false };
    expect(jobSteps(facts({ ...assessed, round }))).toMatchObject({ interviews: 'current', pack: 'notStarted' });
  });

  // AIV-P1-283: the Jobs list's stage.
  it('currentStep: the first current step, null when none is', () => {
    expect(currentStep(facts({}))).toBe('import');
    expect(currentStep(facts({ ...assessed, round: round1(false), packReady: true }))).toBe('interviews');
    expect(currentStep(facts({ ...assessed, round: round1(true), decided: true }))).toBeNull();
  });
});

describe('latestRound', () => {
  const [r1, r1open, r2] = [interview(1, 'completed'), interview(1, 'scheduled'), interview(2, 'to_schedule')];
  it.each([
    ['no interviews', [], null],
    ["Round 1's only scorecard submitted", [r1], { n: 1, name: 'Round 1', submitted: 1, done: true }],
    ['one of two Round 1 scorecards in', [r1, r1open], { n: 1, name: 'Round 1', submitted: 1, done: false }],
    ['Round 2 planned after Round 1', [r1, r2], { n: 2, name: 'Round 2', submitted: 0, done: false }],
  ] as const)('%s', (_, interviews, round) => {
    expect(latestRound(interviews)).toEqual(round);
  });
});

// AIV-P1-165 "After approval, one next step".
describe('addCvsIsNext', () => {
  it.each([
    [{ approved: true, latest: 'approved' }, 'rubric', true],
    // A newer version is open: approving it is the page's primary action.
    [{ approved: true, latest: 'draft' }, 'rubric', false],
    [{ approved: false, latest: 'draft' }, 'rubric', false],
    // The ranking has its own primary actions.
    [{ approved: true, latest: 'approved' }, 'candidates', false],
  ] as const)('%j on %s -> %s', (rubric, page, next) => {
    expect(addCvsIsNext(rubric, page)).toBe(next);
  });
});
