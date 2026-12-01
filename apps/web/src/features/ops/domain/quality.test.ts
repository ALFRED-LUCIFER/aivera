import { describe, expect, it } from 'vitest';
import { qualitySince, qualityView, rate, type QualityCounts, type WorkspaceQuality } from './quality.ts';

// AIV-P1-127: the Scoring quality page from per-workspace counts. Synthetic workspaces from personas.md.
const QUESTIONS = 'assessment.suggestQuestions@1';
const verdict = (
  verdictName: QualityCounts['feedback'][number]['verdict'],
  count: number,
  reasonCode: QualityCounts['feedback'][number]['reasonCode'] = null,
  templateVersion: string | null = QUESTIONS,
): QualityCounts['feedback'][number] => ({
  templateVersion,
  deployment: templateVersion && 'gpt-main',
  verdict: verdictName,
  reasonCode,
  count,
});
const gulf: WorkspaceQuality = {
  id: 'w-gulf',
  name: 'Gulf Talent Partners',
  counts: {
    feedback: [
      verdict('helpful', 36),
      verdict('not_helpful', 9, 'not_relevant_to_job'),
      verdict('corrected', 3, 'wrong_evidence_cited'),
      verdict('corrected', 2, 'claim_treated_as_evidence'),
    ],
    outcomes: [
      { outcome: 'confirmed', count: 4 },
      { outcome: 'contradicted', count: 1 },
      { outcome: 'new_evidence', count: 2 },
    ],
  },
};
const sample: WorkspaceQuality = {
  id: 'w-sample',
  name: 'Sample Logistics LLC',
  counts: { feedback: [verdict('helpful', 2, null, null), verdict('corrected', 1, 'unclear', null)], outcomes: [] },
};

describe('qualityView', () => {
  it('Scenario: Rates per prompt version: 72% helpful, 18% not helpful, 10% corrected with its reason codes', () => {
    const [row] = qualityView([gulf]).versions;
    expect(row).toMatchObject({
      templateVersion: QUESTIONS,
      deployment: 'gpt-main',
      total: 50,
      helpful: { kind: 'percent', value: 72 },
      notHelpful: { kind: 'percent', value: 18 },
      corrected: { kind: 'percent', value: 10 },
      reasons: [
        { code: 'wrong_evidence_cited', count: 3 },
        { code: 'claim_treated_as_evidence', count: 2 },
      ],
    });
  });

  it('tiles sum every workspace; interviews confirming counts confirmed out of confirmed and contradicted', () => {
    const view = qualityView([gulf, sample]);
    expect(view.helpful).toEqual({ kind: 'percent', value: 72 }); // 38 of 53
    expect(view.corrected).toEqual({ kind: 'percent', value: 11 }); // 6 of 53
    expect(view.confirming).toEqual({ kind: 'percent', value: 80 }); // 4 of 5
  });

  it('Scenario: Nothing to count yet: every tile is not yet available', () => {
    expect(qualityView([])).toMatchObject({
      helpful: { kind: 'none' },
      corrected: { kind: 'none' },
      confirming: { kind: 'none' },
      versions: [],
      workspaces: [],
    });
    expect(qualityView([{ ...gulf, counts: { ...gulf.counts, outcomes: [] } }]).confirming).toEqual({ kind: 'none' });
  });

  // SAFETY: mutation check: set MIN_CELL to 1 -> this test failed (Sample Logistics showed its count and rates)
  it('Scenario: Small numbers are hidden: 3 signals read "Too few to show", with no count', () => {
    const view = qualityView([gulf, sample]);
    expect(view.workspaces.find((w) => w.id === 'w-sample')).toEqual({
      id: 'w-sample',
      name: 'Sample Logistics LLC',
      few: true,
    });
    expect(view.versions.find((v) => v.templateVersion === null)).toMatchObject({
      total: null,
      helpful: { kind: 'few' },
      reasons: [],
    });
    expect(view.workspaces.find((w) => w.id === 'w-gulf')).toMatchObject({ few: false, signals: 57 });
  });

  it('rates round to a whole percent; under five read few, none read none', () => {
    expect(rate(2, 3)).toEqual({ kind: 'few' });
    expect(rate(0, 0)).toEqual({ kind: 'none' });
    expect(rate(1, 6)).toEqual({ kind: 'percent', value: 17 });
  });

  it('counts the last 30 days', () => {
    expect(qualitySince(new Date('2026-12-31T00:00:00Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});
