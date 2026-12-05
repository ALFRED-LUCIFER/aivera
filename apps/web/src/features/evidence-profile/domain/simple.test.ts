import { describe, expect, it } from 'vitest';
import type { CandidateRow } from '@/features/ranking/domain/ranking.ts';
import { compareWith, suggestionLine, weakestTwo } from './simple.ts';

// AIV-P1-264: the suggestion line per bucket and top pick, the weakest two areas, and "Compare with #2 and #3".
// Synthetic cast only (docs/00-product/personas.md).

const figures = (backedScore: number, verifiedScore: number | null) => ({ backedScore, verifiedScore });

describe('suggestionLine', () => {
  it.each([
    // Priya Nair on board S.4: 82% match, 72% of it verified, the top pick.
    [figures(82, 59), true, 'interviewTop'],
    [figures(82, 59), false, 'interview'],
    // Only the Interview bucket has a top-pick line: a top pick to verify first reads as any other.
    [figures(75, 10), true, 'verifyFirst'],
    [figures(55, 50), false, 'maybe'],
    // No evidence beyond the CV: nothing is backed, so too little is proven to tell.
    [figures(0, null), true, 'moreEvidence'],
  ] as const)('%j, top pick %s -> %s', (score, top, line) => {
    expect(suggestionLine(score, top)).toBe(line);
  });
});

describe('weakestTwo', () => {
  it("keeps the result's gaps in order, heaviest first, and at most two", () => {
    expect(weakestTwo(['Test data', 'Risk-based testing', 'Programming'])).toEqual(['Test data', 'Risk-based testing']);
    expect(weakestTwo(['Test data'])).toEqual(['Test data']);
    expect(weakestTwo([])).toEqual([]);
  });
});

const row = (personId: string, backedScore: number | null): CandidateRow => ({
  id: `a-${personId}`,
  personId,
  name: personId,
  stage: 'new',
  score:
    backedScore === null
      ? null
      : {
          rank: 1,
          backedScore,
          upperBound: backedScore,
          verifiedScore: 0,
          meetsNeed: 0,
          competencyCount: 11,
          confidence: 'Low',
          missing: [],
          investigate: [],
          skills: [],
          band: null,
          assessedAt: new Date('2026-12-05T08:00:00.000Z'),
        },
});

describe('compareWith', () => {
  const rows = [row('priya', 82), row('fatima', 75), row('hessa', 75), row('karim', 28), row('new', null)];

  it('the top pick compares with #2 and #3; anyone else with the two highest others', () => {
    expect(compareWith(rows, 'priya').map((r) => r.personId)).toEqual(['fatima', 'hessa']);
    expect(compareWith(rows, 'hessa').map((r) => r.personId)).toEqual(['priya', 'fatima']);
  });

  it('never names someone not yet assessed', () => {
    expect(compareWith([row('priya', 82), row('new', null)], 'priya')).toEqual([]);
  });
});
