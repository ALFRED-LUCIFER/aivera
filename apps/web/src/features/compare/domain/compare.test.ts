import { MAX_COMPARED } from '@credalent/assessment';
import { describe, expect, it } from 'vitest';
import type { CandidateRow, Skill } from '@/features/ranking/domain/ranking.ts';
import {
  MAX_COMPARE,
  closingOf,
  compareHref,
  inSentence,
  parseIds,
  recommendations,
  skillsWon,
  tradeoffsInput,
  type CompareRow,
} from './compare.ts';

// AIV-P1-047, AIV-P1-265. Synthetic ids and the synthetic cast only.
const P1 = '0190d4a2-0000-7000-8000-00000000c001';
const P2 = '0190d4a2-0000-7000-8000-00000000c002';

describe('the comparison limits', () => {
  it('holds as many candidates as the assessment module compares', () => {
    expect(MAX_COMPARE).toBe(MAX_COMPARED);
  });

  it('refuses a trade-offs request outside 2 to 10 candidates, or with anything but ids', () => {
    const ask = (candidateIds: unknown) => tradeoffsInput.safeParse({ jobId: P1, candidateIds }).success;
    expect(ask([P1, P2])).toBe(true);
    expect(ask([P1])).toBe(false);
    expect(ask(Array.from({ length: 11 }, () => P1))).toBe(false);
    expect(ask([P1, 'Sara Al Qahtani'])).toBe(false);
  });
});

describe('the comparison address', () => {
  it('names the job and the person ids', () => {
    expect(compareHref('j1', ['p1', 'p2'])).toBe('/app/jobs/j1/compare?ids=p1,p2');
  });

  it('reads the ids in the order given, once each; none when absent', () => {
    expect(parseIds(`${P2},${P1},${P2}`)).toEqual([P2, P1]);
    expect(parseIds(undefined)).toEqual([]);
    expect(parseIds('')).toEqual([]);
  });

  it('is malformed for anything that is not a list of ids', () => {
    expect(parseIds(`${P1},sara`)).toBeNull();
    expect(parseIds([P1, P2])).toBeNull();
    expect(
      parseIds(Array.from({ length: 51 }, (_, i) => `0190d4a2-0000-7000-8000-0000000000${10 + i}`).join()),
    ).toBeNull();
  });
});

const column = (backed: number, upTo: number) => ({ score: { backed, upTo } });

describe('the closing line', () => {
  it('counts the points between the highest and lowest evidence score', () => {
    expect(closingOf([column(68, 84), column(64, 76), column(61, 82)])).toEqual({
      points: 7,
      count: 3,
      couldChange: true,
      partial: false,
    });
  });

  // SAFETY: mutation check: couldChange set to true always -> this test failed
  it('says the order could change only when a lower candidate’s "up to" reaches the highest evidence score', () => {
    expect(closingOf([column(80, 90), column(40, 60)])?.couldChange).toBe(false);
    expect(closingOf([column(70, 70), column(70, 70)])?.couldChange).toBe(false);
  });

  it('is of the scored candidates when someone is not scored yet, and absent with fewer than 2 scored', () => {
    expect(closingOf([column(68, 84), column(61, 82), { score: null }])).toEqual({
      points: 7,
      count: 2,
      couldChange: true,
      partial: true,
    });
    expect(closingOf([column(68, 84), { score: null }])).toBeNull();
  });
});

// Board S.5's QA Automation Engineer: [name, weight, need], then Priya's, Daniel's and Hessa's proven levels. Daniel's
// Programming is proven 3 and claimed 4: the board draws 4, and a claim must not win him its ★.
const SKILLS: [string, number, number, number, number, number][] = [
  ['Automated test suites', 14, 4, 4, 4, 4],
  ['CI test runs', 12, 4, 4, 4, 5],
  ['Test frameworks', 12, 4, 5, 3, 4],
  ['Programming', 10, 4, 3, 3, 3],
  ['Risk-based testing', 9, 3, 2, 4, 2],
  ['API and SQL', 9, 3, 3, 2, 4],
  ['CI/CD and Git', 8, 3, 3, 2, 3],
  ['Accessibility, performance', 7, 3, 3, 3, 3],
  ['Communication', 7, 3, 2, 2, 3],
  ['Cross-browser, mobile', 6, 3, 3, 2, 2],
  ['Test data', 6, 2, 1, 2, 1],
];
const ROWS: CompareRow[] = SKILLS.map(([name, weightPercent, needed]) => ({
  competencyId: name,
  name,
  weightPercent,
  needed,
}));
const skills = (at: 3 | 4 | 5, claims: Record<string, number> = {}): Skill[] =>
  SKILLS.map((s) => ({
    name: s[0],
    weightPercent: s[1],
    levelNeeded: s[2],
    proven: s[at],
    claimed: claims[s[0]] ?? s[at],
  }));
const row = (personId: string, rank: number, backedScore: number, verifiedScore: number | null, of: Skill[]) =>
  ({
    id: `a-${personId}`,
    personId,
    name: personId,
    stage: 'new',
    score: {
      rank,
      backedScore,
      upperBound: 95,
      verifiedScore,
      meetsNeed: 0,
      competencyCount: SKILLS.length,
      confidence: 'Medium',
      missing: [],
      investigate: [],
      skills: of,
      band: null,
      assessedAt: new Date('2026-12-05T08:00:00.000Z'),
    },
  }) satisfies CandidateRow;
// 82% match, 72% of it verified; 75% and 56%; 75% and 52%: all three suggested Interview.
const priya = row('Priya Nair', 1, 82, 59, skills(3));
const daniel = row('Daniel Novak', 2, 75, 42, skills(4, { Programming: 4 }));
const hessa = row('Hessa Al Mazrouei', 3, 75, 39, skills(5));
const unscored: CandidateRow = { id: 'a-new', personId: 'Huda Rahman', name: 'Huda Rahman', stage: 'new', score: null };

describe('Scenario: The top 3 compared, with computed stars and recommendation lines', () => {
  const { strongest, safest, picks } = recommendations([priya, daniel, hessa], ROWS);

  it('marks the one candidate strictly highest on a skill, and nobody on a tie', () => {
    expect(strongest.get('Risk-based testing')).toBe('Daniel Novak');
    expect(strongest.get('Automated test suites')).toBeNull();
    expect(strongest.get('CI/CD and Git')).toBeNull();
  });

  // SAFETY: mutation check: strongestPerSkill read `claimed` for `proven` -> this test failed (Daniel won Programming)
  it('never lets a claimed level win a ★', () => {
    expect(strongest.get('Programming')).toBeNull();
  });

  // SAFETY: mutation check: strongestPerSkill's `at.length === 1` widened to `>= 1` -> this test failed (a tie won a ★)
  it('never awards a ★ on a tie, even a tie at the top of a skill', () => {
    expect(strongest.get('Accessibility, performance')).toBeNull();
    expect(skillsWon(strongest, 'Priya Nair')).toBe(2);
  });

  it('counts each candidate’s skills won', () => {
    expect(['Priya Nair', 'Daniel Novak', 'Hessa Al Mazrouei'].map((id) => skillsWon(strongest, id))).toEqual([
      2, 2, 3,
    ]);
  });

  it('names the safest pick: strictly highest match, suggested Interview', () => {
    expect(safest).toMatchObject({ row: { personId: 'Priya Nair' }, ahead: 7, verified: 72, wins: 2 });
  });

  it('gives each other ★ holder a line for their heaviest ★ skill', () => {
    expect(picks.map((p) => [p.row.personId, p.skill, p.suggestion])).toEqual([
      ['Daniel Novak', 'Risk-based testing', 'interview'],
      ['Hessa Al Mazrouei', 'CI test runs', 'interview'],
    ]);
  });
});

describe('Scenario: No safest pick when the top match is tied or not an Interview suggestion', () => {
  // SAFETY: mutation check: `>` written `>=` in the safest pick's tie test -> this test failed
  it('names nobody safest on a tie at the top, and still says who leads which skill', () => {
    const { safest, picks } = recommendations([daniel, hessa], ROWS);
    expect(safest).toBeNull();
    expect(picks.map((p) => [p.row.personId, p.skill])).toEqual([
      ['Daniel Novak', 'Risk-based testing'],
      ['Hessa Al Mazrouei', 'CI test runs'],
    ]);
  });

  it('names nobody safest when the top match is suggested anything but Interview', () => {
    // 82% match but 40% verified: Verify first.
    const thin = row('Priya Nair', 1, 82, 33, skills(3));
    expect(recommendations([thin, daniel, hessa], ROWS).safest).toBeNull();
    // A lone scored candidate is ahead of nobody.
    expect(recommendations([priya, unscored], ROWS).safest).toBeNull();
  });

  // SAFETY: mutation check: removed `.slice(0, 2)` from recommendations -> this test failed (three lines)
  it('gives at most two "pick if" lines, the first in rank order', () => {
    // Omar alone leads Accessibility, performance: a third ★ holder besides the safest pick.
    const lead = skills(3).map((s) => {
      const level = s.name === 'Accessibility, performance' ? 4 : 0;
      return { ...s, proven: level, claimed: level };
    });
    const fourth = row('Omar Al Suwaidi', 4, 60, 40, lead);
    const { picks } = recommendations([priya, daniel, hessa, fourth], ROWS);
    expect(picks.map((p) => p.row.personId)).toEqual(['Daniel Novak', 'Hessa Al Mazrouei']);
  });

  it('wins no skill for a candidate not yet scored', () => {
    const { strongest, picks } = recommendations([daniel, unscored], ROWS);
    expect(skillsWon(strongest, 'Huda Rahman')).toBe(0);
    expect(picks.map((p) => p.row.personId)).not.toContain('Huda Rahman');
  });
});

describe('a skill inside a sentence', () => {
  it('lowers a word’s first letter, and keeps an initialism', () => {
    expect(['Risk-based testing', 'API and SQL', 'CI test runs', 'Test data'].map(inSentence)).toEqual([
      'risk-based testing',
      'API and SQL',
      'CI test runs',
      'test data',
    ]);
  });
});
