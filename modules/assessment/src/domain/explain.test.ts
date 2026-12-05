import type { EvidenceItemView } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { assess, type EvidenceLink } from './assess.ts';
import { citedLead, factsOf, templateStatements } from './explain.ts';

// AIV-P1-165 §9: what a ranking row's one-line reason cites, from the snapshot alone.
const RUBRIC = {
  versionId: 'rubric-v1',
  competencies: [
    { id: 'c-llm', weightPercent: 40, levelNeeded: 4, type: 'mandatory' as const },
    { id: 'c-eval', weightPercent: 35, levelNeeded: 3, type: 'mandatory' as const },
    { id: 'c-arabic', weightPercent: 25, levelNeeded: 2, type: 'mandatory' as const },
  ],
};
const link = (
  itemId: string,
  competencyId: string,
  level: number,
  provenance: EvidenceLink['provenance'],
  strength: EvidenceLink['strength'] = 'strong',
): EvidenceLink => ({ itemId, competencyId, level, strength, provenance });

describe('citedLead', () => {
  it('cites the work behind the competency that adds most to the backed score', () => {
    const snapshot = assess(RUBRIC, [
      link('repo-llm', 'c-llm', 2, 'corroborated'),
      link('repo-eval', 'c-eval', 4, 'submitted'),
      link('cv-arabic', 'c-arabic', 5, 'claim', 'supporting'),
    ]);
    // 35 in full (level 4, needs 3) outweighs 40 x 2 of 4; the claim, whatever its level, is never the lead while work is proven.
    expect(citedLead(snapshot)).toEqual({ competencyId: 'c-eval', itemId: 'repo-eval', level: 4, claim: false });
  });

  // AIV-P1-271: what a competency adds is capped at the level the job needs, as in the backed score.
  // SAFETY: mutation check: citedLead used weight x proven level again -> this test failed (it led with Arabic, 25 x 5)
  it('work above the need adds no more than its weight: 40 x 3 of 4 leads over 25 at level 5 where the job needs 2', () => {
    const snapshot = assess(RUBRIC, [
      link('repo-llm', 'c-llm', 3, 'submitted'),
      link('repo-arabic', 'c-arabic', 5, 'submitted'),
    ]);
    expect(citedLead(snapshot)).toEqual({ competencyId: 'c-llm', itemId: 'repo-llm', level: 3, claim: false });
  });

  // SAFETY: mutation check: `claim: true` written as `claim: false` in citedLead -> this test failed.
  it('labels the line a claim when nothing is proven: a claim counts zero and is never cited as backing', () => {
    const snapshot = assess(RUBRIC, [
      link('cv-llm', 'c-llm', 3, 'claim', 'supporting'),
      link('cv-eval', 'c-eval', 4, 'claim', 'supporting'),
    ]);
    expect(snapshot.backedScore).toBe(0);
    expect(citedLead(snapshot)).toEqual({ competencyId: 'c-eval', itemId: 'cv-eval', level: 4, claim: true });
  });

  // SAFETY: mutation check: `assess` sorting cited items by id only again -> this test failed (it cited the level-2 commit).
  it('cites the item that sets the proven level, not the first by id', () => {
    const snapshot = assess(RUBRIC, [
      link('a-commit', 'c-eval', 2, 'submitted'),
      link('z-repo', 'c-eval', 4, 'submitted'),
    ]);
    expect(citedLead(snapshot)).toEqual({ competencyId: 'c-eval', itemId: 'z-repo', level: 4, claim: false });
    const claims = assess(RUBRIC, [
      link('a-cv', 'c-eval', 2, 'claim', 'supporting'),
      link('z-cv', 'c-eval', 4, 'claim', 'supporting'),
    ]);
    expect(citedLead(claims)).toEqual({ competencyId: 'c-eval', itemId: 'z-cv', level: 4, claim: true });
  });

  it('cites nothing when the snapshot cites nothing', () => {
    expect(citedLead(assess(RUBRIC, []))).toBeNull();
  });
});

// Only the fields factsOf reads (provenance, excerpt, source label and kind); the rest of EvidenceItemView is unused.
// AIV-P1-146: competency names in the ranking explanation read as the approved rubric writes them.
const itemView = (id: string, provenance: string, kind: string, label: string) =>
  ({
    id,
    provenance,
    excerpt: kind === 'cv' ? 'raised answer accuracy' : 'authored 301 of 340 commits',
    source: { label, kind },
  }) as unknown as EvidenceItemView;

// Each name its own equally weighted competency, all claimed or all independently checked.
const factsFor = (names: string[], provenance: EvidenceLink['provenance']) => {
  const ids = names.map((_, i) => `c${i}`);
  const rubric = {
    versionId: 'rubric-v1',
    competencies: ids.map((id) => ({ id, weightPercent: 10, levelNeeded: 3, type: 'mandatory' as const })),
  };
  const snapshot = assess(
    rubric,
    ids.map((id) => link(`i-${id}`, id, 3, provenance, 'supporting')),
  );
  const items = ids.map((id) => itemView(`i-${id}`, provenance, 'repository', 'rag-service'));
  return factsOf(snapshot, new Map(ids.map((id, i) => [id, names[i] ?? ''])), items);
};

describe('Scenario Outline: A list of competency names reads as written', () => {
  // SAFETY: mutation check: the comma branch put back for a single name holding " and " (`names.length < 2 ||` dropped
  // from listText) -> the "Retrieval and evaluation" row failed (", and Retrieval and evaluation").
  it.each([
    [['Retrieval and evaluation'], 'Retrieval and evaluation'],
    [['Data modelling'], 'Data modelling'],
    [['Queue reliability', 'Incident response'], 'Queue reliability and Incident response'],
    [
      ['Retrieval and evaluation', 'LLM systems in production'],
      'Retrieval and evaluation, and LLM systems in production',
    ],
    [
      ['Payments integration', 'Reconciliation', 'Data modelling'],
      'Payments integration, Reconciliation, and Data modelling',
    ],
  ])('%j reads "%s" in the claims and in the checked facts line', (names, text) => {
    expect(factsFor(names, 'claim').values['claimNames']).toBe(text);
    expect(factsFor(names, 'corroborated').factsText).toBe(
      `Independently checked work backs the heaviest ${names.length === 1 ? 'competency' : 'competencies'}: ${text}, {checkedWeight} of the weight.`,
    );
  });
});

describe('Scenario: The template explanation names a single open claim whose name holds "and"', () => {
  // Daniel Novak (synthetic) on Senior AI Engineer: only "Retrieval and evaluation" (20%) rests on claims.
  it('reads the name as written, cites the facts line, and never calls the claim backed', () => {
    const rubric = {
      versionId: 'rubric-v1',
      competencies: [
        { id: 'c-python', weightPercent: 55, levelNeeded: 4, type: 'mandatory' as const },
        { id: 'c-retrieval', weightPercent: 20, levelNeeded: 3, type: 'mandatory' as const },
        { id: 'c-cost', weightPercent: 25, levelNeeded: 3, type: 'mandatory' as const },
      ],
    };
    const snapshot = assess(rubric, [
      link('repo', 'c-python', 5, 'corroborated'),
      link('cv', 'c-retrieval', 4, 'claim', 'supporting'),
    ]);
    const names = new Map([
      ['c-python', 'Python service engineering'],
      ['c-retrieval', 'Retrieval and evaluation'],
      ['c-cost', 'Cost and reliability'],
    ]);
    const items = [itemView('repo', 'corroborated', 'repository', 'rag-service'), itemView('cv', 'claim', 'cv', 'CV')];
    const statements = templateStatements(factsOf(snapshot, names, items));
    const claims = {
      text: 'One competency carrying 20% of the weight still rests on claims: Retrieval and evaluation.',
      citations: [
        {
          itemId: null,
          label: 'Snapshot',
          quote: 'Still resting on claims: Retrieval and evaluation, 20% of the weight.',
        },
      ],
    };
    expect(statements.filter((s) => s.text.includes('Retrieval and evaluation'))).toEqual([claims]);
    expect(JSON.stringify(statements)).not.toContain(': , and');
  });
});
