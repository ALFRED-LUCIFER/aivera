import { describe, expect, it } from 'vitest';
import { coverageCounts, roleCoveragePercent, thinCompetencies, type RoleEvidence } from './evidence.ts';

// AIV-P2-027 and AIV-P2-026: thin evidence and coverage over each approved job's top 10.
const role = (jobId: string, backedFor: Record<string, number>, ranked = 10, weights: Record<string, number> = {}) =>
  ({
    jobId,
    jobTitle: `Job ${jobId}`,
    competencies: Object.keys(backedFor).map((id) => ({ id, name: id, weightPercent: weights[id] ?? 10 })),
    ranked: Array.from({ length: ranked }, (_, i) => ({
      candidateId: `c${i}`,
      cells: Object.entries(backedFor).map(([competencyId, n]) => ({
        competencyId,
        strength: i < n ? 'medium' : i % 2 ? 'claim' : null,
      })),
    })),
  }) satisfies RoleEvidence;

describe('Scenario: Thin evidence is a gap to close', () => {
  // SAFETY: mutation check: compared `backed < THIN_MAX` -> the 3 of 10 case failed
  it('3 of 10 backed is thin, 4 of 10 is not', () => {
    const thin = thinCompetencies([role('a', { three: 3, four: 4 })]);
    expect(thin.map((t) => [t.name, t.backed, t.of])).toEqual([['three', 3, 10]]);
  });

  it('only the top 10 count, and a claim counts zero', () => {
    const r = role('a', { nlp: 2 }, 14);
    // Candidates 11 to 14 backed: they are outside the top 10.
    for (const row of r.ranked.slice(10)) row.cells = [{ competencyId: 'nlp', strength: 'strong' }];
    expect(thinCompetencies([r])).toMatchObject([
      { name: 'nlp', backed: 2, of: 10, unbacked: ['c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9'] },
    ]);
  });

  it('Supporting work does not back a competency, as for the first pass', () => {
    const r = role('a', { x: 0 });
    for (const row of r.ranked) row.cells = [{ competencyId: 'x', strength: 'supporting' }];
    expect(thinCompetencies([r])).toMatchObject([{ name: 'x', backed: 0 }]);
  });

  it('fewest backed first, then the heaviest', () => {
    const thin = thinCompetencies([
      role('ai', { nlp: 2, cost: 3 }, 10, { nlp: 10, cost: 15 }),
      role('pm', { stakeholders: 3 }, 10, { stakeholders: 10 }),
    ]);
    expect(thin.map((t) => `${t.name} ${t.backed}`)).toEqual(['nlp 2', 'cost 3', 'stakeholders 3']);
  });

  it('nothing thin when every competency is backed for at least 4 of the top 10', () => {
    expect(thinCompetencies([role('a', { x: 4, y: 10 })])).toEqual([]);
  });

  it('backed for everyone on a short ranking (3 of 3) is not thin: there is nobody to ask', () => {
    expect(thinCompetencies([role('a', { x: 3 }, 3)])).toEqual([]);
  });

  it('a role with nobody ranked has no thin competencies and no coverage', () => {
    expect(thinCompetencies([role('a', { x: 0 }, 0)])).toEqual([]);
    expect(roleCoveragePercent(role('a', { x: 0 }, 0))).toBeNull();
  });
});

describe('Scenario: Evidence coverage', () => {
  it('counts backed cells over every ranked role’s top 10', () => {
    expect(coverageCounts([role('a', { x: 5, y: 10 }), role('b', { z: 1 }), role('c', { w: 3 }, 0)])).toEqual({
      roles: 2,
      cells: 30,
      backed: 16,
    });
    expect(roleCoveragePercent(role('a', { x: 5, y: 10 }))).toBe(75);
  });
});
