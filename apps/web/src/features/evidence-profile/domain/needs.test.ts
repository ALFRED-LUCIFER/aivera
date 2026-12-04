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

// AIV-P1-257: `inspected` from the cited items. [proven item ids, claim item ids] against these items' provenance.
const ITEMS = [
  { id: 'cv', provenance: 'claim' },
  { id: 'notes', provenance: 'awaiting-defence' },
  { id: 'sample', provenance: 'submitted' },
  { id: 'repo', provenance: 'corroborated' },
] as const;
const cites = (proven: string[], claims: string[]): CompetencyResult => ({
  ...result(['Performance testing', 10, proven.length ? 1 : 0, 2, 3]),
  proven: { level: proven.length ? 1 : 0, itemIds: proven } as CompetencyResult['proven'],
  claimItemIds: claims,
});
const inspected = (proven: string[], claims: string[]) =>
  needRows([cites(proven, claims)], new Map([['Performance testing', 'Performance testing']]), ITEMS)[0]?.inspected;

describe('needRows: inspected (AIV-P1-257)', () => {
  it.each([
    ['nothing is cited', [], [], false],
    ['only a CV claim is cited', [], ['cv'], false],
    ["only the candidate's word awaiting an interview is cited", [], ['cv', 'notes'], false],
    ['a checked repository backs the proven level', ['repo'], ['cv'], true],
  ])('%s -> %s', (_, proven, claims, expected) => {
    expect(inspected(proven, claims)).toBe(expected);
  });

  // SAFETY: mutation check: `|| evidence.some(...)` removed from `inspected` -> this test failed (a work sample that
  // shows level 0 read "Not inspected yet")
  it('a submitted work sample cited at level 0 is inspected: its shortfall is never softened (AGENTS.md 1.6)', () => {
    expect(inspected([], ['cv', 'sample'])).toBe(true);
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
