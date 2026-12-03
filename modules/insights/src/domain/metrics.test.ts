import { describe, expect, it } from 'vitest';
import { baselineOf, formatMetric, METRIC_KEYS, METRICS, readMetric, type HireCounts } from './metrics.ts';

// AIV-P2-024: metrics that state their basis.
const noHires: HireCounts = { hires: 0, interviewsOnHiredJobs: 0, jobsUnderWay: 0, interviewsOnJobsUnderWay: 0 };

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
    const counts = { hires: 4, interviewsOnHiredJobs: 38, jobsUnderWay: 0, interviewsOnJobsUnderWay: 0 };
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
    const counts = { hires: 0, interviewsOnHiredJobs: 0, jobsUnderWay: 2, interviewsOnJobsUnderWay: 19 };
    const { projection, actual } = readMetric('interviews_per_completed_hire', counts, null);
    expect(projection).toEqual({ basis: 'projection', value: 9.5, sample: { n: 19, of: 2 } });
    expect(formatMetric('interviews_per_completed_hire', projection)).toBe('9.5');
    expect(actual.basis).toBe('not_yet_available');
  });
});

it('every metric has a definition with a next step', () => {
  for (const key of METRIC_KEYS) expect(METRICS[key].nextStep).toMatch(/^[a-z_]+$/);
});
