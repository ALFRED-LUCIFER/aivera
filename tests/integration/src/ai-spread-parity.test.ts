import { spreadOf } from '@credalent/ai/evals';
import { assess, type EvidenceLink, type RubricInput } from '@credalent/assessment';
import { describe, expect, it } from 'vitest';

// AIV-P1-160: `pnpm ai:eval --live --repeat` computes the "up to" bound without `@credalent/assessment` (that import
// would be a cycle), so this proves its copy of the formula gives what `assess` gives for the same links as claims.
// No database: it sits here because only the integration suite depends on both packages. Synthetic ids only.
// The CV rule is checked by its effect on the bound, not against guardLinks, which the evidence module does not expose.

type Link = { competencyId: string; level: number; strength: string; sources: string[] };
/** One live answer: the links that count toward the bound, and those the CV rule drops (a CV citation above Supporting). */
type Run = { kept: Link[]; dropped?: Link[] };

const link = (competencyId: string, level: number, strength = 'supporting', sources = ['S1']): Link => ({
  competencyId,
  level,
  strength,
  sources,
});
const output = ({ kept, dropped = [] }: Run) => ({
  links: [...kept, ...dropped].map(({ sources, ...rest }) => ({
    ...rest,
    label: 'claim',
    citations: sources.map((sourceId) => ({ sourceId, quote: 'not read' })),
  })),
});
const claims = ({ kept }: Run): EvidenceLink[] =>
  kept.map((l, i) => ({
    itemId: `item-${i}`,
    competencyId: l.competencyId,
    level: l.level,
    strength: 'claim',
    provenance: 'claim',
  }));

/** The golden case's rubric (weights and the level needed as given, or none) and its CV (S1) and document (S2) sources. */
const caseOf = (weights: Record<string, number | undefined>, levelNeeded?: number) =>
  ({
    id: 'parity',
    input: {
      competencies: Object.entries(weights).map(([id, weightPercent]) => ({ id, weightPercent, levelNeeded })),
    },
    sources: [
      { id: 'S1', kind: 'cv', text: 'not read' },
      { id: 'S2', kind: 'document', text: 'not read' },
    ],
  }) as unknown as Parameters<typeof spreadOf>[1];
// A case that states no level needed is read as needing 5, the scale's top.
const rubricOf = (weights: Record<string, number>, levelNeeded = 5): RubricInput => ({
  versionId: 'rubric-parity',
  competencies: Object.entries(weights).map(([id, weightPercent]) => ({
    id,
    weightPercent,
    levelNeeded,
    type: 'mandatory',
  })),
});

const expectParity = (golden: Parameters<typeof spreadOf>[1], rubric: RubricInput, runs: Run[]) => {
  const upper = runs.map((run) => assess(rubric, claims(run)).upperBound);
  for (const [i, run] of runs.entries())
    expect(spreadOf('evidence.mapToCompetency', golden, [output(run)])?.bound).toEqual({
      min: upper[i],
      max: upper[i],
    });
  expect(spreadOf('evidence.mapToCompetency', golden, runs.map(output))?.bound).toEqual({
    min: Math.min(...upper),
    max: Math.max(...upper),
  });
  return upper;
};

describe("the spread's bound is assess's upper bound (AIV-P1-160)", () => {
  it('weighted competencies: a run that leaves one out, and repeated links on one competency', () => {
    const weights = { 'c-api': 45, 'c-ci': 35, 'c-docs': 20 };
    const upper = expectParity(caseOf(weights), rubricOf(weights), [
      { kept: [link('c-api', 3), link('c-ci', 4), link('c-docs', 2)] },
      { kept: [link('c-api', 2), link('c-api', 5), link('c-api', 1), link('c-docs', 3)] },
      { kept: [link('c-ci', 1)] },
    ]);
    expect(upper).toEqual([63, 57, 7]);
  });

  it('a case that states the level needed caps each competency at it, as assess does (5 Dec 2026)', () => {
    const weights = { 'c-api': 45, 'c-ci': 35, 'c-docs': 20 };
    const upper = expectParity(caseOf(weights, 3), rubricOf(weights, 3), [
      { kept: [link('c-api', 3), link('c-ci', 4), link('c-docs', 2)] },
      { kept: [link('c-api', 5), link('c-docs', 3)] },
      { kept: [link('c-ci', 1)] },
    ]);
    expect(upper).toEqual([93, 65, 12]);
  });

  it('equal weights, as every golden case has them: the case states none, the rubric splits 100 evenly', () => {
    const ids = ['c-a', 'c-b', 'c-c', 'c-d', 'c-e', 'c-f', 'c-g', 'c-h'];
    const upper = expectParity(
      caseOf(Object.fromEntries(ids.map((id) => [id, undefined]))),
      rubricOf(Object.fromEntries(ids.map((id) => [id, 12.5]))),
      [
        { kept: [link('c-a', 3), link('c-b', 3), link('c-c', 3), link('c-d', 2)] },
        { kept: [link('c-a', 4), link('c-h', 1, 'claim')] },
        { kept: [] },
      ],
    );
    expect(upper).toEqual([28, 13, 0]);
  });

  it('a CV link above Supporting does not widen the bound; one that also cites a document does', () => {
    const weights = { 'c-api': 50, 'c-ci': 50 };
    const upper = expectParity(caseOf(weights), rubricOf(weights), [
      { kept: [link('c-api', 2)], dropped: [link('c-api', 5, 'strong'), link('c-ci', 4, 'medium')] },
      { kept: [link('c-ci', 4, 'medium', ['S1', 'S2'])] },
    ]);
    expect(upper).toEqual([20, 40]);
  });
});
