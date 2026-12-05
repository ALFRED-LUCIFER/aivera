import type { EvidenceItemView } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { ADVANCE_SHARE, FACTS_ID, memberSummary, recommendedAction, sourcesOf } from './summary.ts';

// AIV-P2-011: the facts a pack member's summary reads, from their snapshot. Synthetic cast and opaque ids only.
const id = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const NAMES = new Map([
  ['llm', 'LLM systems in production'],
  ['rag', 'Retrieval and evaluation'],
  ['py', 'Python services'],
  ['cost', 'Cost and reliability'],
  ['product', 'Product judgement'],
  ['arabic', 'Arabic and bilingual NLP'],
]);
const item = (
  n: number,
  kind: EvidenceItemView['source']['kind'],
  provenance: string,
  excerpt: string,
  competencyIds: string[] = [],
) =>
  ({
    id: id(n),
    provenance,
    excerpt,
    source: { kind, label: `Source ${n}` },
    competencies: competencyIds.map((competencyId) => ({ competencyId })),
  }) as unknown as EvidenceItemView;
const competency = (
  competencyId: string,
  weightPercent: number,
  levelNeeded: number,
  proven: number,
  itemIds: string[],
  claimedLevel = proven,
  claimItemIds: string[] = [],
  mandatory = false,
) => ({
  competencyId,
  mandatory,
  weightPercent,
  levelNeeded,
  proven: (proven === 0 ? { level: 0, itemIds: [] } : { level: proven, itemIds }) as never,
  claimedLevel: claimedLevel as never,
  claimItemIds,
});

// Sara Al Qahtani's snapshot, as the golden case decisions.summariseMember/sara-advance reads it.
const SARA = [
  competency('arabic', 10, 3, 0, [], 4, [id(6)]),
  competency('llm', 25, 4, 4, [id(2)]),
  competency('rag', 20, 4, 5, [id(3), 'an-interview-id']),
  competency('py', 15, 3, 4, [id(4)]),
  competency('cost', 15, 3, 0, [], 3, [id(5)]),
  competency('product', 15, 3, 0, []),
];
// The demo seed's snapshots on Senior AI Engineer version 2 (tools/seed/src/cast.ts): LLM, retrieval, Python and
// product judgement are mandatory; cost and Arabic are desirable.
const sae = (levels: Record<string, [proven: number, claimed?: number]>) =>
  (
    [
      ['llm', 25, 4, true],
      ['rag', 20, 4, true],
      ['py', 15, 3, true],
      ['cost', 15, 2, false],
      ['arabic', 10, 2, false],
      ['product', 15, 3, true],
    ] as const
  ).map(([key, weight, needed, mandatory]) => {
    const [proven, claimed = proven] = levels[key] ?? [0];
    const claims = claimed > proven ? [id(5)] : [];
    return competency(key, weight, needed, proven, proven ? [id(2)] : [], claimed, claims, mandatory);
  });
const SARA_SEED = sae({ llm: [5], rag: [5], py: [3], product: [3], cost: [0, 4], arabic: [0, 4] });
const HUDA = sae({ llm: [4], rag: [4], py: [5], arabic: [5], cost: [0, 4], product: [0, 3] });
const ARJUN = sae({ llm: [4], rag: [3], py: [5], product: [3], cost: [0, 3] });

const EVIDENCE = [
  item(2, 'repository', 'corroborated', 'authored 412 of 460 commits in llm-eval-harness between March and October'),
  item(3, 'repository', 'corroborated', 'deployed the retrieval service behind the merchant assistant'),
  item(4, 'document', 'submitted', 'design note for the order-status API'),
  item(5, 'cv', 'claim', 'cut the cost per request of the merchant assistant by 38%'),
  item(6, 'cv', 'claim', 'built Arabic intent classification for a bilingual support bot'),
  item(7, 'interview_note', 'submitted', 'Defended the evaluation design.'),
  item(8, 'repository', 'corroborated', 'not cited by the snapshot'),
];

describe('sourcesOf: the facts and excerpts a pack member is summarised from', () => {
  it("writes the golden case's facts, heaviest first: the share of the weight met, then each competency's level and what shows it", () => {
    const [facts] = sourcesOf(SARA, NAMES, EVIDENCE);
    expect(facts).toMatchObject({ id: FACTS_ID, label: 'Assessment', kind: 'document' });
    expect(facts?.text).toBe(
      [
        'Work meets the need on competencies holding 60% of the weight.',
        'LLM systems in production, 25% of the weight, needs level 4: independently checked work shows level 4, which meets the need.',
        'Retrieval and evaluation, 20% of the weight, needs level 4: independently checked work shows level 5, which meets the need.',
        'Python services, 15% of the weight, needs level 3: submitted work shows level 4, which meets the need.',
        'Cost and reliability, 15% of the weight, needs level 3: a claim with nothing to inspect, level 3 if it holds.',
        'Product judgement, 15% of the weight, needs level 3: no evidence yet.',
        'Arabic and bilingual NLP, 10% of the weight, needs level 3: a claim with nothing to inspect, level 4 if it holds.',
      ].join('\n'),
    );
  });

  it('a level short of the need says so, with what the claims would add', () => {
    const [facts] = sourcesOf([competency('rag', 100, 4, 2, [id(4)], 4, [id(5)])], NAMES, EVIDENCE);
    expect(facts?.text.split('\n')).toEqual([
      'Work meets the need on competencies holding 0% of the weight.',
      'Retrieval and evaluation, 100% of the weight, needs level 4: submitted work shows level 2, short of the need; claims would take it to level 4.',
    ]);
  });

  // AIV-P1-270: the facts mark each mandatory competency and name the ones short of the need, so the facts and the
  // stored action agree and the hold's focus names the evidence to ask for. A desirable gap is not named there.
  it("Scenario: The facts name the mandatory gap the action rests on (Huda Al Mansoori's snapshot)", () => {
    const [facts] = sourcesOf(HUDA, NAMES, EVIDENCE);
    const lines = facts?.text.split('\n') ?? [];
    expect(lines[0]).toMatch(/ A mandatory competency is short of the need: Product judgement\.$/);
    expect(lines).toContain(
      'Product judgement, mandatory, 15% of the weight, needs level 3: a claim with nothing to inspect, level 3 if it holds.',
    );
    // A desirable competency's line is unchanged.
    expect(lines).toContain(
      'Cost and reliability, 15% of the weight, needs level 2: a claim with nothing to inspect, level 4 if it holds.',
    );
  });

  it('several mandatory gaps are named heaviest first, comma-separated; a desirable gap is not named', () => {
    const [facts] = sourcesOf(
      [
        competency('cost', 30, 3, 0, [], 3, [id(5)], true),
        competency('rag', 60, 4, 2, [id(4)], 2, [], true),
        competency('arabic', 10, 3, 0, []),
      ],
      NAMES,
      EVIDENCE,
    );
    expect(facts?.text.split('\n')[0]).toBe(
      'Work meets the need on competencies holding 0% of the weight. A mandatory competency is short of the need: Retrieval and evaluation, Cost and reliability.',
    );
  });

  it('the excerpts are the items the snapshot cites, heaviest competency first, then the interview notes as `interview`; never an interview id or an uncited item', () => {
    const [, ...items] = sourcesOf(SARA, NAMES, EVIDENCE);
    expect(items.map((s) => [s.id, s.kind])).toEqual([
      [id(2), 'repo'],
      [id(3), 'repo'],
      [id(4), 'document'],
      [id(5), 'cv'],
      [id(6), 'cv'],
      [id(7), 'interview'],
    ]);
    expect(items[0]).toEqual({
      id: id(2),
      label: 'Source 2',
      kind: 'repo',
      text: 'authored 412 of 460 commits in llm-eval-harness between March and October',
    });
  });
});

// AIV-P2-093: Noura Al Ketbi's "QA Automation Engineer" snapshot after a Round 1 scorecard; synthetic ids only.
describe('Scenario Outline: the facts line names what backs a proven level and its limit', () => {
  const QA = new Map([
    ['e2e', 'End-to-end test automation'],
    ['api', 'API and contract testing'],
    ['flaky', 'Flaky test repair'],
  ]);
  const INTERVIEW = 'an-interview-id';
  const qa = [
    item(11, 'repository', 'submitted', 'contract tests for the orders API'),
    item(12, 'repository', 'corroborated', 'consumer-driven contracts for the payments API'),
    item(13, 'interview_note', 'submitted', 'Walked through a contract test for a breaking change.', ['api']),
  ];
  const facts = (apiItems: string[]) =>
    sourcesOf(
      [competency('e2e', 40, 4, 0, []), competency('api', 30, 3, 3, apiItems), competency('flaky', 30, 3, 0, [])],
      QA,
      qa,
    )[0]?.text.split('\n') ?? [];
  const INTERVIEW_ONLY =
    'the Round 1 interview shows level 3, which meets the need; no work has been inspected for it.';

  // SAFETY: mutation check: made the interview-only level fall through to "submitted work" -> this test failed
  it.each([
    ['the Round 1 interview only', [INTERVIEW], INTERVIEW_ONLY],
    ['a submitted repository excerpt', [id(11)], 'submitted work shows level 3, which meets the need.'],
    ['a corroborated repository excerpt', [id(12)], 'independently checked work shows level 3, which meets the need.'],
    [
      'a submitted repository excerpt and the interview',
      [id(11), INTERVIEW],
      'submitted work shows level 3, which meets the need.',
    ],
    ['an interview note item only', [id(13)], INTERVIEW_ONLY],
  ])('backed by %s', (_backing, apiItems, line) => {
    expect(facts(apiItems)[2]).toBe(`API and contract testing, 30% of the weight, needs level 3: ${line}`);
  });

  // SAFETY: mutation check: counted any level with no work item as the interview's again -> this test failed
  it('a level whose item is gone and that has no Round 1 note is neither work nor the interview', () => {
    const [gone] = sourcesOf([competency('flaky', 100, 3, 3, [id(99)])], QA, qa);
    expect(gone?.text.split('\n')).toEqual([
      'Work meets the need on competencies holding 0% of the weight; levels on record with no inspected work available meet it on another 100%, so the need is met on 100% in all.',
      'Flaky test repair, 100% of the weight, needs level 3: level 3 is on record, which meets the need; no inspected work is available for it.',
    ]);
    // The facts' total is the share the card's action is decided on: they never disagree.
    expect(recommendedAction([competency('flaky', 100, 3, 3, [id(99)])])).toBe('advance');
  });

  it('the share line counts an interview-backed level apart, never as work', () => {
    expect(facts([INTERVIEW])[0]).toBe(
      'Work meets the need on competencies holding 0% of the weight; the Round 1 interview alone meets it on another 30%, so the need is met on 30% in all.',
    );
    expect(facts([id(11), INTERVIEW])[0]).toBe('Work meets the need on competencies holding 30% of the weight.');
  });

  it('the notes behind an interview-backed level are among the sources, within the bound of three', () => {
    const later = [14, 15, 16].map((n) => item(n, 'interview_note', 'submitted', `Later note ${n}.`, ['e2e']));
    const ids = (apiItems: string[]) =>
      sourcesOf([competency('api', 100, 3, 3, apiItems)], QA, [...qa, ...later])
        .slice(1)
        .map((s) => s.id);
    expect(ids([INTERVIEW])).toEqual([id(13), id(15), id(16)]);
    expect(ids([id(11)])).toEqual([id(11), id(14), id(15), id(16)]);
  });
});

// SAFETY: mutation check: recommendedAction compared with > instead of >= -> this test failed (50% held)
describe('recommendedAction: the recommendation is decided from the snapshot, never a rejection', () => {
  it(`advance when the work meets the need on at least ${ADVANCE_SHARE}% of the weight, otherwise hold`, () => {
    expect(recommendedAction(SARA)).toBe('advance'); // 60%
    expect(recommendedAction([competency('llm', 50, 4, 4, [id(2)]), competency('rag', 50, 4, 3, [id(3)])])).toBe(
      'advance',
    ); // exactly 50%
    expect(recommendedAction([competency('llm', 49, 4, 4, [id(2)]), competency('rag', 51, 4, 3, [id(3)])])).toBe(
      'hold',
    );
    expect(recommendedAction([competency('rag', 100, 3, 0, [], 5, [id(5)])])).toBe('hold'); // a claim alone counts zero
  });

  // AIV-P1-270. Hold asks for the evidence; nobody is rejected or removed by it (AGENTS.md 1.5, 1.6).
  // SAFETY: mutation check: removed `&& mandatoryGaps(competencies).length === 0` -> the two tests below failed (Huda
  // and Arjun read "advance")
  it('Scenario Outline: the seeded snapshots: Sara (75%) advances; Huda (70%) and Arjun (55%) hold on a mandatory gap', () => {
    expect(recommendedAction(SARA_SEED)).toBe('advance');
    expect(recommendedAction(HUDA)).toBe('hold'); // Product judgement rests on a CV claim
    expect(recommendedAction(ARJUN)).toBe('hold'); // Retrieval and evaluation proven at 3, needs 4
  });

  it('Scenario: Below half of the weight is still a hold, with every mandatory competency met', () => {
    const mandatory = competency('llm', 45, 4, 4, [id(2)], 4, [], true);
    expect(recommendedAction([mandatory, competency('cost', 55, 3, 0, [])])).toBe('hold');
  });

  it('hold while a mandatory competency is proven below the level needed, whatever share is met', () => {
    const met = competency('llm', 80, 4, 4, [id(2)], 4, [], true);
    const short = (mandatory: boolean) => competency('rag', 20, 4, 3, [id(3)], 3, [], mandatory);
    expect(recommendedAction([met, short(true)])).toBe('hold');
    // A claim does not close a mandatory gap: it counts zero (AGENTS.md 1.6).
    expect(recommendedAction([met, competency('rag', 20, 4, 0, [], 5, [id(5)], true)])).toBe('hold');
    // A desirable competency short of the need does not hold anyone back.
    expect(recommendedAction([met, short(false)])).toBe('advance');
    expect(recommendedAction([met, competency('rag', 20, 4, 4, [id(3)], 4, [], true)])).toBe('advance');
  });
});

describe('memberSummary: what a stored summary may hold', () => {
  const statement = {
    text: 'The candidate built it.',
    citations: [{ itemId: null, label: 'Assessment', quote: 'q', claim: false }],
  };
  const summary = {
    strengths: [statement],
    risks: [],
    round1: null,
    recommendation: { action: 'advance', focus: null, citations: statement.citations },
  };

  it('a statement or a recommendation with no citation, or a recommendation to reject, is not a summary', () => {
    expect(memberSummary.safeParse(summary).success).toBe(true);
    expect(memberSummary.safeParse({ ...summary, strengths: [{ ...statement, citations: [] }] }).success).toBe(false);
    expect(
      memberSummary.safeParse({ ...summary, recommendation: { ...summary.recommendation, citations: [] } }).success,
    ).toBe(false);
    expect(
      memberSummary.safeParse({ ...summary, recommendation: { ...summary.recommendation, action: 'reject' } }).success,
    ).toBe(false);
  });
});
