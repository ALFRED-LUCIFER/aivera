import { describe, expect, it } from 'vitest';
import { metCompetencies, overviewLine, type OverviewCompetency } from './overview.ts';

// AIV-P1-175: "Competencies met" and the line under "Side by side". Synthetic competencies only.
const names = ['Retrieval', 'Evaluation', 'LLM application engineering', 'Production MLOps', 'Arabic NLP'];
const competencies: OverviewCompetency[] = names.map((name, i) => ({
  competencyId: `c${i}`,
  name,
  weightPercent: 30 - i * 5,
  needed: 3,
}));
/** One member's levels: [proven, claimed] per competency, in `names` order; the job needs 3 on each. */
const member = (...levels: [number, number][]) => ({
  levels: levels.map(([proven, claimed], i) => ({
    competencyId: `c${i}`,
    name: names[i] ?? '',
    proven,
    claimed,
    needed: 3,
  })),
});
const sara = member([1, 3], [1, 2], [0, 2], [0, 1], [0, 0]);
const arjun = member([0, 2], [0, 1], [0, 1], [0, 0], [0, 1]);

describe('metCompetencies', () => {
  it('nobody proven at the level needed: 0 of 5', () => {
    expect(metCompetencies(competencies, [sara, arjun])).toEqual([]);
  });

  it('a competency is met when at least one member is proven at or above the needed level', () => {
    const huda = member([3, 3], [4, 5], [2, 3], [0, 0], [0, 0]);
    expect(metCompetencies(competencies, [sara, huda]).map((c) => c.name)).toEqual(['Retrieval', 'Evaluation']);
  });

  // SAFETY: mutation check: compared `row.claimed` in place of `row.proven` in meets() -> this test failed
  it('Scenario: Claims never count as met: Arjun claimed at 4 and proven at 2 on a competency that needs 3', () => {
    const claimed = member([2, 4], [0, 0], [0, 0], [0, 0], [0, 0]);
    expect(metCompetencies(competencies, [claimed])).toEqual([]);
    expect(overviewLine(competencies, [claimed])).toEqual({ key: 'closest', leader: 0, on: ['Retrieval'] });
  });

  it('a member whose assessment was replaced (no levels) is left out', () => {
    expect(metCompetencies(competencies, [{ levels: null }])).toEqual([]);
  });
});

describe('overviewLine', () => {
  it('no competency met: Sara comes closest on Retrieval and Evaluation', () => {
    expect(overviewLine(competencies, [sara, arjun])).toEqual({
      key: 'closest',
      leader: 0,
      on: ['Retrieval', 'Evaluation'],
    });
  });

  it('a tie goes to pack order', () => {
    expect(overviewLine(competencies, [sara, { ...sara }])).toMatchObject({ key: 'closest', leader: 0 });
  });

  it('a tie on highest-proven competencies goes to the member listed first', () => {
    const a = member([2, 2], [0, 0], [0, 0], [0, 0], [0, 0]);
    const b = member([0, 0], [2, 2], [0, 0], [0, 0], [0, 0]);
    expect(overviewLine(competencies, [a, b])).toMatchObject({ key: 'closest', leader: 0, on: ['Retrieval'] });
    expect(overviewLine(competencies, [b, a])).toMatchObject({ key: 'closest', leader: 0, on: ['Evaluation'] });
  });

  it('met: the leader is the member meeting the most, with the list of what they meet', () => {
    const huda = member([3, 3], [0, 0], [4, 5], [0, 0], [0, 0]);
    expect(overviewLine(competencies, [sara, huda])).toEqual({
      key: 'met',
      leader: 1,
      met: ['Retrieval', 'LLM application engineering'],
      total: 5,
    });
  });

  it('nothing proven by anyone: no one comes closest', () => {
    const none = member([0, 3], [0, 0], [0, 0], [0, 0], [0, 0]);
    expect(overviewLine(competencies, [none])).toEqual({ key: 'none' });
  });

  it('a replaced member is left out of the line; with no levels at all there is no line', () => {
    expect(overviewLine(competencies, [{ levels: null }, sara])).toMatchObject({ leader: 1 });
    expect(overviewLine(competencies, [{ levels: null }])).toBeNull();
  });
});
