import { describe, expect, it } from 'vitest';
import type { CandidateRow, Skill } from './ranking.ts';
import {
  bestAt,
  gap,
  matchPercent,
  strengths,
  strongestPerSkill,
  suggestion,
  suggestionCounts,
  topPick,
  topThree,
  verifiedPercent,
} from './simple.ts';

// AIV-P1-263: the Gherkin "The suggestion follows the stated thresholds and never reads the claim range", and the
// top pick and strongest-per-skill tie rules. Synthetic cast only (docs/00-product/personas.md).

const skill = (name: string, weightPercent: number, levelNeeded: number, proven: number, claimed = proven): Skill => ({
  name,
  weightPercent,
  levelNeeded,
  proven,
  claimed,
});

const row = (
  personId: string,
  backedScore: number,
  verifiedScore: number | null,
  skills: Skill[] = [],
): CandidateRow => ({
  id: `a-${personId}`,
  personId,
  name: personId,
  stage: 'new',
  score: {
    rank: 1,
    backedScore,
    upperBound: 95,
    verifiedScore,
    meetsNeed: 0,
    competencyCount: 11,
    confidence: 'Low',
    missing: [],
    investigate: ['Test data'],
    skills,
    band: null,
    assessedAt: new Date('2026-12-05T08:00:00.000Z'),
  },
});

describe('suggestion: the stated thresholds, never the claim range', () => {
  it.each([
    [70, 35, 70, 50, 'interview'],
    [70, 34, 70, 49, 'verifyFirst'],
    [60, 29, 60, 48, 'verifyFirst'],
    [69, 69, 69, 100, 'maybe'],
    [59, 10, 59, 17, 'maybe'],
    [50, 0, 50, 0, 'maybe'],
    [49, 49, 49, 100, 'moreEvidence'],
    [0, 0, 0, null, 'moreEvidence'],
  ] as const)('backed %i, verified %i: match %i, verified %s%, %s', (backed, verified, match, percent, bucket) => {
    const score = { backedScore: backed, verifiedScore: verified };
    expect(matchPercent(score)).toBe(match);
    expect(verifiedPercent(score)).toBe(percent);
    expect(suggestion(score)).toBe(bucket);
  });

  it('a result with no verified figure yet needs more evidence, and shows "not yet available"', () => {
    expect(verifiedPercent({ backedScore: 80, verifiedScore: null })).toBeNull();
    expect(suggestion({ backedScore: 80, verifiedScore: null })).toBe('moreEvidence');
  });

  // SAFETY: mutation check: `suggestion` read `upperBound` as the match -> this test failed (Interview for 50 backed).
  it('ignores the "up to" bound whatever it is', () => {
    const fifty = row('anna', 50, 50).score as NonNullable<CandidateRow['score']>;
    expect(fifty.upperBound).toBe(95);
    expect(suggestion(fifty)).toBe('maybe');
    expect(suggestion(row('karim', 0, 0).score as NonNullable<CandidateRow['score']>)).toBe('moreEvidence');
  });

  it('counts each suggestion across the scored rows only', () => {
    const rows = [
      row('a', 82, 59),
      row('b', 75, 30),
      row('c', 55, 30),
      row('d', 28, 5),
      { ...row('e', 0, 0), score: null },
    ];
    expect(suggestionCounts(rows)).toEqual({ interview: 1, verifyFirst: 1, maybe: 1, moreEvidence: 1 });
  });
});

describe('topPick', () => {
  it('is rank 1 when strictly ahead of rank 2', () => {
    expect(topPick([row('priya', 82, 59), row('daniel', 75, 42)])).toBe('priya');
    expect(topPick([row('priya', 82, 59)])).toBe('priya');
  });

  // SAFETY: mutation check: `topPick` named rank 1 on a tie -> this test failed ('daniel').
  it('names nobody on a tie, or with nothing backed', () => {
    expect(topPick([row('daniel', 75, 42), row('hessa', 75, 39)])).toBeNull();
    expect(topPick([row('karim', 0, 0)])).toBeNull();
    expect(topPick([])).toBeNull();
  });
});

// AIV-P1-277: "Your top 3" holds only backed candidates; a claims-only order is tied bands, not a top 3.
describe('topThree', () => {
  it('is empty while nobody has a backed score above 0', () => {
    expect(topThree([row('sneha', 0, 0), row('hessa', 0, 0), { ...row('lukas', 0, 0), score: null }])).toEqual([]);
  });

  // SAFETY: mutation check: dropped the backed > 0 filter from `topThree` -> this test failed (sneha and hessa listed).
  it('never lifts a backed-0 candidate into it, whatever their "up to"', () => {
    const youssef = row('youssef', 31, 10);
    const sneha = row('sneha', 0, 0);
    expect(sneha.score?.upperBound).toBe(95);
    expect(topThree([youssef, sneha, row('hessa', 0, 0)]).map((r) => r.personId)).toEqual(['youssef']);
    expect(topThree([row('a', 80, 60), row('b', 70, 50), row('c', 60, 30), row('d', 50, 20)])).toHaveLength(3);
  });
});

const frameworks = (proven: number) => [skill('Test frameworks', 12, 4, proven)];

describe('strongestPerSkill', () => {
  it('is the one candidate with the strictly highest proven level', () => {
    expect(
      strongestPerSkill([row('priya', 82, 59, frameworks(5)), row('daniel', 75, 42, frameworks(3))], 'Test frameworks'),
    ).toBe('priya');
  });

  // SAFETY: mutation check: picked the first of the best on a tie -> this test failed ('priya').
  it('names nobody on a tie or with nothing proven, and a claim never counts', () => {
    expect(
      strongestPerSkill([row('priya', 82, 59, frameworks(4)), row('hessa', 75, 39, frameworks(4))], 'Test frameworks'),
    ).toBeNull();
    const claimOnly = [skill('Test frameworks', 12, 4, 0, 5)];
    expect(
      strongestPerSkill([row('priya', 82, 59, claimOnly), row('hessa', 75, 39, frameworks(0))], 'Test frameworks'),
    ).toBeNull();
  });
});

describe('strengths, gap and best at', () => {
  const skills = [
    skill('Automated test suites', 14, 4, 4),
    skill('CI test runs', 12, 4, 2, 4),
    skill('Test frameworks', 12, 4, 5),
    skill('Test data', 6, 2, 1),
  ];

  it('takes the two heaviest skills at the need, tagging a claim "from the CV"', () => {
    expect(strengths(skills)).toEqual([
      { name: 'Automated test suites', source: 'proven' },
      { name: 'CI test runs', source: 'cv' },
    ]);
  });

  it('names the first gap and the skill proven highest', () => {
    // CI test runs (proven 2, need 4) is the heaviest below the need; Automated test suites (4 of 4, heavier) is not.
    expect(gap(skills)).toBe('CI test runs');
    // SAFETY: mutation check: gap counted skills at the need (proven <= need) -> this test failed.
    expect(gap([skill('Automated test suites', 14, 4, 4, 5)])).toBeNull();
    expect(bestAt(skills)).toBe('Test frameworks');
    expect(bestAt([skill('Programming', 10, 4, 0, 3)])).toBeNull();
  });
});
