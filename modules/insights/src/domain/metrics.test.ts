import { describe, expect, it } from 'vitest';
import { baselineOf, formatMetric, METRIC_KEYS, METRICS, readMetric, type HireCounts } from './metrics.ts';

// AIV-P2-024: metrics that state their basis.
const noHires: HireCounts = {
  hires: 0,
  interviewsOnHiredJobs: 0,
  jobsUnderWay: 0,
  interviewsOnJobsUnderWay: 0,
  candidatesOnHiredJobs: 0,
  candidatesOnJobsUnderWay: 0,
  ownerInterviewsOnHiredJobs: 0,
  ownerInterviewsOnJobsUnderWay: 0,
};

describe('Scenario: No data means no figure', () => {
  // SAFETY: mutation check: `measured` returned `{ basis, value: 0 }` when `of` is 0 -> this test failed
  it('interviews per completed hire is not yet available, null, with no hire completed', () => {
    const { actual } = readMetric('interviews_per_completed_hire', noHires, null);
    expect(actual).toEqual({ basis: 'not_yet_available', value: null });
    expect(formatMetric('interviews_per_completed_hire', actual)).toBeNull();
  });

  it('every metric is null, never 0, when nothing was counted', () => {
    expect(readMetric('shortlist_acceptance_rate', { decided: 0, accepted: 0 }, null).actual.value).toBeNull();
    expect(readMetric('interviews_per_completed_hire', noHires, null).projection.value).toBeNull();
  });
});

describe('Scenario: An observed value carries its sample', () => {
  it('7 of 9 agreed to interview is 78%, observed, small sample', () => {
    const { actual } = readMetric('shortlist_acceptance_rate', { decided: 9, accepted: 7 }, null);
    expect(actual).toEqual({ basis: 'observed', value: 7 / 9, sample: { n: 7, of: 9 }, note: 'small_sample' });
    expect(formatMetric('shortlist_acceptance_rate', actual)).toBe('78%');
  });

  // SAFETY: mutation check: compared `of <= MIN_SAMPLE` -> the 10 of 10 case failed
  it.each([
    [9, 'small_sample'],
    [10, undefined],
  ])('a sample of %i is noted %s', (of, note) => {
    const { actual } = readMetric('shortlist_acceptance_rate', { decided: of, accepted: 1 }, null);
    expect('note' in actual ? actual.note : undefined).toBe(note);
  });

  it('interviews per completed hire, once hires complete, is observed with its sample', () => {
    const counts = { ...noHires, hires: 4, interviewsOnHiredJobs: 38 };
    const { actual } = readMetric('interviews_per_completed_hire', counts, null);
    expect(actual).toEqual({ basis: 'observed', value: 9.5, sample: { n: 38, of: 4 }, note: 'small_sample' });
  });
});

describe('Scenario: A baseline is never shown as the workspace result', () => {
  it('with none entered, it is ~18, a baseline labelled illustrative', () => {
    const baseline = baselineOf('interviews_per_completed_hire', null);
    expect(baseline).toEqual({ basis: 'baseline', value: 18, note: 'illustrative_baseline' });
    expect(formatMetric('interviews_per_completed_hire', baseline)).toBe('~18');
  });

  it("the workspace's own baseline wins, with its source and no ~", () => {
    const baseline = baselineOf('interviews_per_completed_hire', { value: 22, source: '2025 hiring report' });
    expect(baseline).toEqual({ basis: 'baseline', value: 22, source: '2025 hiring report' });
    expect(formatMetric('interviews_per_completed_hire', baseline)).toBe('22');
  });

  it('a metric with no typical figure has no baseline at all', () => {
    expect(baselineOf('shortlist_acceptance_rate', null)).toEqual({ basis: 'not_yet_available', value: null });
  });
});

describe('Scenario: A projection is labelled as an estimate', () => {
  it('19 interviews across 2 jobs under way project 9.5', () => {
    const counts = { ...noHires, jobsUnderWay: 2, interviewsOnJobsUnderWay: 19 };
    const { projection, actual } = readMetric('interviews_per_completed_hire', counts, null);
    expect(projection).toEqual({ basis: 'projection', value: 9.5, sample: { n: 19, of: 2 } });
    expect(formatMetric('interviews_per_completed_hire', projection)).toBe('9.5');
    expect(actual.basis).toBe('not_yet_available');
  });
});

it('every metric has a definition with a next step', () => {
  for (const key of METRIC_KEYS) expect(METRICS[key].nextStep).toMatch(/^[a-z_]+$/);
});

// AIV-P2-032 and AIV-P2-026: the counts behind the North Star once a hire completes, and the supporting metrics.
describe('Scenario: Recording a hire makes the metric observed', () => {
  it('11 interviews held on the hired job over 1 hire is 11, observed, small sample', () => {
    const { actual } = readMetric(
      'interviews_per_completed_hire',
      { ...noHires, hires: 1, interviewsOnHiredJobs: 11 },
      null,
    );
    expect(actual).toEqual({ basis: 'observed', value: 11, sample: { n: 11, of: 1 }, note: 'small_sample' });
    expect(formatMetric('interviews_per_completed_hire', actual)).toBe('11');
  });
});

describe('Scenario Outline: Each supporting metric states its value and basis', () => {
  it('time to decision is the median in days over the decided packs, observed', () => {
    const { actual, baseline, projection } = readMetric('time_to_decision', { decided: 4, medianDays: 6.2 }, null);
    expect(actual).toEqual({ basis: 'observed', value: 6.2, sample: { n: 4, of: 4 } });
    expect(formatMetric('time_to_decision', actual)).toBe('6 days');
    expect(baseline.basis).toBe('not_yet_available');
    expect(projection.basis).toBe('not_yet_available');
  });

  it('time to decision is not yet available before a pack is decided', () => {
    expect(readMetric('time_to_decision', { decided: 0, medianDays: null }, null).actual.value).toBeNull();
  });

  it('evidence coverage is backed cells over cells, with the roles as its sample', () => {
    const { actual } = readMetric('evidence_coverage', { roles: 4, cells: 100, backed: 64 }, null);
    expect(actual).toEqual({ basis: 'observed', value: 0.64, sample: { n: 4, of: 4 } });
    expect(formatMetric('evidence_coverage', actual)).toBe('64%');
  });

  // SAFETY: mutation check: `hiring_manager_hours_per_hire.actual` returned the projection -> this test failed
  it('before a hire, candidates interviewed and hiring manager hours are projections only', () => {
    const counts = { ...noHires, jobsUnderWay: 5, candidatesOnJobsUnderWay: 19, ownerInterviewsOnJobsUnderWay: 35 };
    const candidates = readMetric('candidates_interviewed_per_completed_hire', counts, null);
    expect(candidates.actual.basis).toBe('not_yet_available');
    expect(formatMetric('candidates_interviewed_per_completed_hire', candidates.projection)).toBe('3.8');
    expect(formatMetric('candidates_interviewed_per_completed_hire', candidates.baseline)).toBe('~8');
    const hours = readMetric('hiring_manager_hours_per_hire', counts, null);
    expect(hours.actual.value).toBeNull();
    expect(hours.projection.basis).toBe('projection');
    expect(formatMetric('hiring_manager_hours_per_hire', hours.projection)).toBe('7 h');
    expect(formatMetric('hiring_manager_hours_per_hire', hours.baseline)).toBe('~24 h');
  });
});
