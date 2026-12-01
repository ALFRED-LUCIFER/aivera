import type { Job, JobHeader, RubricVersion } from '@credalent/jobs';
import { describe, expect, it } from 'vitest';
import { addCvsIsNext, jobHeaderView, parseJobPage } from './jobHeader.ts';

const job = { id: 'j1', title: 'Senior AI Engineer', team: 'Engineering', location: 'DIFC, Dubai' } as Job;
const saved = new Date('2026-11-03T08:00:00.000Z');
const version = (n: number, status: RubricVersion['status']) => ({ version: n, status }) as RubricVersion;
const header = (more: Partial<JobHeader>): JobHeader => ({
  job: { ...job, createdAt: saved },
  approved: null,
  latest: null,
  publicSlug: null,
  ...more,
});
const lines = (h: JobHeader, assessed = 0) =>
  Object.fromEntries(jobHeaderView(h, null, assessed, null, 0, false).stages.map((s) => [s.page, s.line]));

describe('Job header stage lines (AIV-P1-011, AIV-P1-100)', () => {
  it('Senior AI Engineer, version 2 approved, 212 imported and 64 assessed: seven stages in order', () => {
    const view = jobHeaderView(
      header({ approved: version(2, 'approved'), latest: version(2, 'approved') }),
      'Head of Engineering',
      64,
      null,
      212,
      false,
    );
    expect(view).toMatchObject({ hiringOwner: 'Head of Engineering', assessed: 64, rubric: { approved: true } });
    expect(view.stages.map((s) => [s.page, s.line])).toEqual([
      ['rubric', { key: 'approved', values: { version: 2 } }],
      ['import', { key: 'imported', values: { count: 212 } }],
      ['evidence', { key: 'assessed', values: { count: 64 } }],
      ['candidates', { key: 'topReady', values: { count: 10 } }],
      ['calibrate', { key: 'notStarted' }],
      ['interviews', { key: 'notStarted' }],
      ['pack', { key: 'notStarted' }],
    ]);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual([
      'rubric',
      'import',
      'evidence',
      'candidates',
    ]);
  });

  // The Gherkin "Stage lines before and while candidates arrive", and the ranking's 1 to 9 and 10 or more.
  it.each([
    ['a draft rubric and no applications', null, 0, 0, ['notStarted', 'afterApproval', 'afterApproval']],
    ['approved, 3 applications, 0 scored', 1, 3, 0, ['imported', 'notStarted', 'notStarted']],
    ['approved, 40 applications, 6 scored', 1, 40, 6, ['imported', 'assessed', 'ranked']],
    ['approved, 40 applications, 9 scored', 1, 40, 9, ['imported', 'assessed', 'ranked']],
    ['approved, 40 applications, 10 scored', 1, 40, 10, ['imported', 'assessed', 'topReady']],
  ] as const)('%s', (_, approvedVersion, imported, assessed, keys) => {
    const h = approvedVersion
      ? header({ approved: version(approvedVersion, 'approved') })
      : header({ latest: version(1, 'draft') });
    const l = Object.fromEntries(
      jobHeaderView(h, null, assessed, null, imported, false).stages.map((s) => [s.page, s.line]),
    );
    expect([l.import?.key, l.evidence?.key, l.candidates?.key]).toEqual(keys);
    if (keys[2] === 'ranked') expect(l.candidates).toEqual({ key: 'ranked', values: { count: assessed } });
    expect(l.calibrate?.key).toBe(approvedVersion ? 'notStarted' : 'afterApproval');
  });

  it('an approved version stays the scoring guide line while a newer one waits for approval', () => {
    const h = header({ approved: version(2, 'approved'), latest: version(3, 'awaiting_approval') });
    expect(lines(h)).toMatchObject({
      rubric: { key: 'approved', values: { version: 2 } },
      evidence: { key: 'notStarted' },
      candidates: { key: 'notStarted' },
    });
  });

  it('a draft rubric: evidence and ranking start after approval, and the scoring guide is not done', () => {
    const view = jobHeaderView(header({ latest: version(1, 'draft') }), null, 0, null, 0, false);
    expect(Object.fromEntries(view.stages.map((s) => [s.page, s.line]))).toMatchObject({
      rubric: { key: 'draft', values: { version: 1 } },
      evidence: { key: 'afterApproval' },
      candidates: { key: 'afterApproval' },
    });
    expect(view.rubric).toEqual({ approved: false, latest: 'draft' });
    expect(view.stages.filter((s) => s.done)).toEqual([]);
  });

  it('no scoring guide yet reads "Not started"', () => {
    expect(lines(header({}))).toMatchObject({ rubric: { key: 'notStarted' }, candidates: { key: 'afterApproval' } });
  });

  it('AIV-P1-101: "Bring in candidates" counts applications from every source, before approval too', () => {
    const draft = header({ latest: version(1, 'draft') });
    const line = (imported: number) => jobHeaderView(draft, null, 0, null, imported, false).stages[1];
    expect(line(212)).toEqual({ page: 'import', line: { key: 'imported', values: { count: 212 } }, done: true });
    expect(line(0)?.line).toEqual({ key: 'notStarted' });
  });

  // AIV-P1-172 "Done steps are ticked": a step is done once its line reports something; one assessed is enough.
  it.each([
    ['20 people were imported', { imported: 20 }, 'import', { key: 'imported', values: { count: 20 } }],
    ['2 people are assessed', { imported: 20, assessed: 2 }, 'evidence', { key: 'assessed', values: { count: 2 } }],
    ['2 people are ranked', { imported: 20, assessed: 2 }, 'candidates', { key: 'ranked', values: { count: 2 } }],
    ['a Round 1 scorecard is in', { submitted: 1 }, 'interviews', { key: 'submitted', values: { count: 1 } }],
    ['the decision pack is ready', { shortlistReady: true }, 'pack', { key: 'shortlistReady' }],
    ['version 1 of the scoring guide is approved', {}, 'rubric', { key: 'approved', values: { version: 1 } }],
  ] as const)('%s: its step is done with its line', (_, state, page, line) => {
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
    expect(view.stages.find((stage) => stage.page === page)).toEqual({ page, line, done: true });
  });

  it('nothing in yet: only the approved scoring guide is done', () => {
    const view = jobHeaderView(header({ approved: version(2, 'approved') }), null, 0, null, 0, false);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual(['rubric']);
    expect(view.stages.find((s) => s.page === 'interviews')?.line).toEqual({ key: 'notStarted' });
  });

  it('assessed people on a job whose scoring guide is no longer approved do not tick Evidence or Ranking', () => {
    const view = jobHeaderView(header({ latest: version(1, 'draft') }), null, 3, null, 3, false);
    expect(view.stages.filter((s) => s.done).map((s) => s.page)).toEqual(['import']);
  });

  it('AIV-P2-011: the Decision stage reads "Shortlist ready" while the job has an undecided pack', () => {
    const approved = header({ approved: version(2, 'approved') });
    expect(jobHeaderView(approved, null, 3, null, 3, true).stages[6]?.line).toEqual({ key: 'shortlistReady' });
    expect(jobHeaderView(approved, null, 3, null, 3, false).stages[6]?.line).toEqual({ key: 'notStarted' });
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
