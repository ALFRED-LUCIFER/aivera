import type { Job, JobHeader, RubricVersion } from '@credalent/jobs';
import { describe, expect, it } from 'vitest';
import { addCvsIsNext, jobHeaderView, parseJobPage } from './jobHeader.ts';

const job = { id: 'j1', title: 'Senior AI Engineer', team: 'Engineering', location: 'DIFC, Dubai' } as Job;
const version = (n: number, status: RubricVersion['status']) => ({ version: n, status }) as RubricVersion;
const header = (more: Partial<JobHeader>): JobHeader => ({
  job,
  approved: null,
  latest: null,
  publicSlug: null,
  ...more,
});
/** [count, waits] per step. */
const steps = (h: JobHeader, assessed = 0, imported = 0, submitted = 0) =>
  Object.fromEntries(
    jobHeaderView(h, null, assessed, null, imported, false, null, submitted).stages.map((s) => [
      s.page,
      [s.count, s.waits],
    ]),
  );

describe('Job header steps (AIV-P1-011, AIV-P1-100, AIV-P1-255)', () => {
  it('Senior AI Engineer, version 2 approved, 212 imported and 64 assessed: seven steps in order with their counts', () => {
    const view = jobHeaderView(
      header({ approved: version(2, 'approved'), latest: version(2, 'approved') }),
      'Head of Engineering',
      64,
      null,
      212,
      false,
    );
    expect(view).toMatchObject({ hiringOwner: 'Head of Engineering', assessed: 64, rubric: { approved: true } });
    // Only Candidates, Evidence and Interviews carry a count; the scoring guide's version is the header chip's.
    expect(view.stages.map((s) => [s.page, s.count, s.waits])).toEqual([
      ['rubric', 0, false],
      ['import', 212, false],
      ['evidence', 64, false],
      ['candidates', 0, false],
      ['calibrate', 0, false],
      ['interviews', 0, false],
      ['pack', 0, false],
    ]);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual([
      'rubric',
      'import',
      'evidence',
      'candidates',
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
    // People can be brought in before approval; nothing is assessed, ranked or calibrated until then.
    expect(steps(h, assessed, imported)).toEqual({
      rubric: [0, false],
      import: [imported, false],
      evidence: [assessed, waits],
      candidates: [0, waits],
      calibrate: [0, waits],
      interviews: [0, false],
      pack: [0, false],
    });
  });

  it('an approved version stays in force while a newer one waits for approval: nothing waits', () => {
    const h = header({ approved: version(2, 'approved'), latest: version(3, 'awaiting_approval') });
    expect(steps(h)).toMatchObject({ evidence: [0, false], candidates: [0, false] });
    expect(jobHeaderView(h, null, 0, null, 0, false).rubric).toEqual({ approved: true, latest: 'awaiting_approval' });
  });

  it('a draft rubric: evidence and ranking start after approval, and the scoring guide is not done', () => {
    const view = jobHeaderView(header({ latest: version(1, 'draft') }), null, 0, null, 0, false);
    expect(view.rubric).toEqual({ approved: false, latest: 'draft' });
    expect(view.stages.filter((s) => s.waits).map((s) => s.page)).toEqual(['evidence', 'candidates', 'calibrate']);
    expect(view.stages.filter((s) => s.done)).toEqual([]);
  });

  it('people assessed before the scoring guide lost its approval are not counted on Evidence', () => {
    expect(steps(header({ latest: version(1, 'draft') }), 3, 3).evidence).toEqual([0, true]);
  });

  // AIV-P1-172 "Done steps are ticked": a step is done once it has something to report; one assessed is enough.
  it.each([
    ['20 people were imported', { imported: 20 }, 'import', 20],
    ['2 people are assessed', { imported: 20, assessed: 2 }, 'evidence', 2],
    ['2 people are ranked', { imported: 20, assessed: 2 }, 'candidates', 0],
    ['a Round 1 scorecard is in', { submitted: 1 }, 'interviews', 1],
    ['the decision pack is ready', { shortlistReady: true }, 'pack', 0],
    ['version 1 of the scoring guide is approved', {}, 'rubric', 0],
  ] as const)('%s: its step is done, with its count', (_, state, page, count) => {
    const s: { imported?: number; assessed?: number; submitted?: number; shortlistReady?: boolean } = state;
    const view = jobHeaderView(
      header({ approved: version(1, 'approved') }),
      null,
      s.assessed ?? 0,
      null,
      s.imported ?? 0,
      s.shortlistReady ?? false,
      null,
      s.submitted ?? 0,
    );
    expect(view.stages.find((stage) => stage.page === page)).toEqual({ page, count, done: true, waits: false });
  });

  it('nothing in yet: only the approved scoring guide is done', () => {
    const view = jobHeaderView(header({ approved: version(2, 'approved') }), null, 0, null, 0, false);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual(['rubric']);
  });

  it('assessed people on a job whose scoring guide is no longer approved do not tick Evidence or Ranking', () => {
    const view = jobHeaderView(header({ latest: version(1, 'draft') }), null, 3, null, 3, false);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual(['import']);
  });

  it('AIV-P2-011: the Decision step is done while the job has an undecided pack', () => {
    const approved = header({ approved: version(2, 'approved') });
    expect(jobHeaderView(approved, null, 3, null, 3, true).stages[6]?.done).toBe(true);
    expect(jobHeaderView(approved, null, 3, null, 3, false).stages[6]?.done).toBe(false);
  });

  it('AIV-P1-165: an agency job carries its client for "Client: Falcon Pay"; in-house there is none', () => {
    expect(jobHeaderView(header({}), null, 0, null, 0, false, 'Falcon Pay').client).toBe('Falcon Pay');
    expect(jobHeaderView(header({}), null, 0, null, 0, false).client).toBeNull();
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
