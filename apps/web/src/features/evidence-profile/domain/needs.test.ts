import type { CompetencyResult } from '@credalent/assessment';
import { describe, expect, it } from 'vitest';
import { claimedLevels, LABEL_LINE, needRows, needSummary, radarLabel, radarShape, type NeedRow } from './needs.ts';

// AIV-P1-044. Sara as the Candidate artboard draws her: [name, weight, proven, claimed, needed].
const SARA: [string, number, number, number, number][] = [
  ['LLM systems in production', 25, 5, 5, 4],
  ['Retrieval and evaluation', 20, 5, 5, 4],
  ['Python service engineering', 15, 3, 4, 3],
  ['Product judgement', 15, 3, 4, 3],
  ['Cost and reliability', 15, 1, 4, 2],
  ['Arabic and bilingual NLP', 10, 0, 4, 2],
];
const result = ([name, weightPercent, proven, claimedLevel, levelNeeded]: (typeof SARA)[number]): CompetencyResult => ({
  competencyId: name,
  weightPercent,
  levelNeeded,
  mandatory: true,
  proven: { level: proven, itemIds: [] } as CompetencyResult['proven'],
  claimedLevel: claimedLevel as CompetencyResult['claimedLevel'],
  claimItemIds: [],
});
const names = new Map(SARA.map(([name]) => [name, name]));
const row = (proven: number, claimed: number, needed: number): NeedRow => ({
  competencyId: 'c',
  name: 'Cost and reliability',
  proven,
  claimed,
  needed,
});

describe('needRows', () => {
  it('gives one row per named competency, heaviest first, with the proven, claimed and needed levels', () => {
    const rows = needRows(SARA.toReversed().map(result), names);
    // Equal weights keep the order they arrive in, as the evidence cards do.
    expect(rows.map((r) => [r.name, r.proven, r.claimed, r.needed])).toEqual([
      ['LLM systems in production', 5, 5, 4],
      ['Retrieval and evaluation', 5, 5, 4],
      ['Cost and reliability', 1, 4, 2],
      ['Product judgement', 3, 4, 3],
      ['Python service engineering', 3, 4, 3],
      ['Arabic and bilingual NLP', 0, 4, 2],
    ]);
  });

  it('gives no row to a competency the approved rubric does not name', () => {
    expect(needRows(SARA.map(result), new Map([['Product judgement', 'Product judgement']]))).toHaveLength(1);
  });
});

// AIV-P1-257: `inspected` from the evidence linked to the competency, whether or not the result cites it.
const COMPETENCY = 'Performance testing';
const linked = (provenance: string, level = 2, competencyId = COMPETENCY) => ({
  provenance: provenance as 'claim',
  competencies: [{ jobId: 'job', competencyId, level }],
});
/** The row of a result that cites `proven` item ids, against the candidate's `evidence`. */
const inspected = (evidence: ReturnType<typeof linked>[], proven: string[] = []) =>
  needRows(
    [
      {
        ...result([COMPETENCY, 10, proven.length ? 1 : 0, 2, 3]),
        proven: { level: proven.length ? 1 : 0, itemIds: proven } as CompetencyResult['proven'],
      },
    ],
    new Map([[COMPETENCY, COMPETENCY]]),
    evidence,
  )[0]?.inspected;

describe('needRows: inspected (AIV-P1-257)', () => {
  it.each([
    ['nothing is linked', [], false],
    ['only a CV claim is linked', [linked('claim')], false],
    ["only the candidate's word awaiting an interview is linked", [linked('claim'), linked('awaiting-defence')], false],
    ['checked work is linked to another competency only', [linked('corroborated', 4, 'API testing')], false],
  ])('%s -> not inspected', (_, evidence, expected) => {
    expect(inspected(evidence)).toBe(expected);
  });

  it('something behind the proven level is inspected, whatever the evidence list holds', () => {
    expect(inspected([], ['repo'])).toBe(true);
  });

  // SAFETY: mutation check: `inspected` read `claimItemIds` instead of the linked evidence -> both rows failed: the
  // assessment cites neither item (a level-0 link and a contradicted item are in neither list), so the row read "Not
  // inspected yet" over work that was looked at
  it.each([
    ['a submitted Medium work sample linked at level 0, cited in neither list', linked('submitted', 0)],
    ['an item two sources disagree on, cited in neither list', linked('contradictory')],
  ])('%s is inspected: a real shortfall is never softened (AGENTS.md 1.6)', (_, item) => {
    expect(inspected([linked('claim'), item])).toBe(true);
  });

  it('carries no `inspected` where the evidence was not read (the decision pack), and the summary is unchanged', () => {
    const rows = needRows(SARA.map(result), names);
    expect(rows.every((r) => !('inspected' in r))).toBe(true);
    expect(needSummary(needRows(SARA.map(result), names, []))).toEqual(needSummary(rows));
  });
});

describe('needSummary', () => {
  it('Scenario: Summary count: Sara meets the need on 4 of 6, and both gaps would close if the claims hold', () => {
    expect(needSummary(needRows(SARA.map(result), names))).toEqual({ meets: 4, gaps: 2, closing: 2 });
  });

  // SAFETY: mutation check: `r.proven < r.needed` -> `r.claimed < r.needed` -> this test failed (a claim met the need)
  it('never counts a claim as meeting the need', () => {
    expect(needSummary([row(1, 5, 2)])).toEqual({ meets: 0, gaps: 1, closing: 1 });
  });

  it('Scenario: A gap with no claim does not close', () => {
    expect(needSummary([row(1, 1, 3), row(1, 2, 3), row(0, 4, 2)])).toEqual({ meets: 0, gaps: 3, closing: 1 });
  });
});

const levels = (proven: number[], claimed: number[]) =>
  claimedLevels(proven.map((p, i) => ({ ...row(p, claimed[i] ?? 0, 3), competencyId: `c${i}` })));

describe('radarShape', () => {
  it("draws the artboard's proven shape for Sara's six levels", () => {
    expect(radarShape([5, 5, 3, 3, 1, 0])).toBe('270,70 365.3,125 327.2,213 270,246 250.9,191 270,180');
  });

  // AIV-P1-172 "The claimed outline is a whole shape".
  it('plots the claimed outline at max(proven, claimed), one closed shape never inside the proven one', () => {
    expect(levels([1, 2, 0, 3, 1, 2], [3, 2, 0, 3, 4, 2])).toEqual([3, 2, 0, 3, 4, 2]);
    // A stored claimed level below the proven one (no claim on record) still follows the proven shape.
    expect(levels([1, 2, 3], [0, 0, 4])).toEqual([1, 2, 4]);
  });
});

describe('radarLabel (AIV-P1-165 §11)', () => {
  it.each([
    ['Arabic NLP', ['Arabic NLP']],
    ['Retrieval and evaluation', ['Retrieval and', 'evaluation']],
    // AIV-P1-172: three lines, so the rubric's names stay whole.
    ['Working with engineering and design', ['Working with', 'engineering and', 'design']],
    ['LLM system deployment and reliability', ['LLM system', 'deployment and', 'reliability']],
    ['Cloud infrastructure management', ['Cloud', 'infrastructure', 'management']],
    ['Internationalisation', ['Internationalisat…']],
    ['Working with engineering, design and research teams', ['Working with', 'engineering,', 'design and resear…']],
  ])('%s -> %j', (name, lines) => {
    expect(radarLabel(name)).toEqual(lines);
  });

  it('never gives a line the chart has no room for', () => {
    for (const name of ['Cost and reliability', 'LLM systems in production at scale', 'A'.repeat(60)])
      for (const line of radarLabel(name)) expect(line.length).toBeLessThanOrEqual(LABEL_LINE);
  });
});
