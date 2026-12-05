import { PROVENANCES, STRENGTHS, type Provenance, type Strength } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import {
  assess,
  confidenceFor,
  counts,
  sixtieths,
  uncappedScore,
  verifiedScore,
  withoutVerified,
  type EvidenceLink,
  type RubricInput,
} from './assess.ts';

// The Senior AI Engineer rubric version 2 (tools/seed/src/cast.ts SAE_V2): weights 25/20/15/15/10/15.
const LLM = 'c-llm';
const RETRIEVAL = 'c-retrieval';
const PYTHON = 'c-python';
const COST = 'c-cost';
const ARABIC = 'c-arabic';
const PRODUCT = 'c-product';
const SAE_V2: RubricInput = {
  versionId: 'rubric-v2',
  competencies: [
    { id: LLM, weightPercent: 25, levelNeeded: 4, type: 'mandatory' },
    { id: RETRIEVAL, weightPercent: 20, levelNeeded: 4, type: 'mandatory' },
    { id: PYTHON, weightPercent: 15, levelNeeded: 3, type: 'mandatory' },
    { id: COST, weightPercent: 15, levelNeeded: 2, type: 'desirable' },
    { id: ARABIC, weightPercent: 10, levelNeeded: 2, type: 'desirable' },
    { id: PRODUCT, weightPercent: 15, levelNeeded: 3, type: 'mandatory' },
  ],
};

const link = (
  itemId: string,
  competencyId: string,
  level: number,
  strength: Strength,
  provenance: Provenance,
): EvidenceLink => ({ itemId, competencyId, level, strength, provenance });

// Sara Al Qahtani's synthetic evidence (cast.ts EVIDENCE), with the level each item shows.
const SARA = [
  link('sara-merchant', LLM, 5, 'strong', 'corroborated'),
  link('sara-harness', RETRIEVAL, 5, 'strong', 'corroborated'),
  link('sara-serve', PYTHON, 3, 'medium', 'submitted'),
  link('sara-reference', PRODUCT, 3, 'medium', 'corroborated'),
  link('sara-cost-claim', COST, 4, 'supporting', 'claim'),
  link('sara-arabic-claim', ARABIC, 4, 'claim', 'awaiting-defence'),
];
// Arjun Menon's: no item for Arabic NLP.
const ARJUN = [
  link('arjun-kyc', LLM, 4, 'strong', 'submitted'),
  link('arjun-notebook', RETRIEVAL, 3, 'medium', 'submitted'),
  link('arjun-queue', PYTHON, 5, 'strong', 'corroborated'),
  link('arjun-oncall-claim', COST, 3, 'supporting', 'claim'),
  link('arjun-decision', PRODUCT, 3, 'medium', 'submitted'),
];

const of = (result: ReturnType<typeof assess>, id: string) => result.competencies.find((c) => c.competencyId === id);
// The fields a non-counting item must never move.
const proven = (r: ReturnType<typeof assess>) => ({
  backed: r.backedScore,
  meets: r.meetsNeed,
  missing: r.missingCritical,
  confidence: r.confidence,
  levels: r.competencies.map((c) => c.proven),
});

describe("Scenario: Sara's assessment on rubric version 2", () => {
  // Owner decision 5 Dec 2026: the score is capped at the level the job needs (it replaces 20 Nov's 63 up to 83).
  const sara = assess(SAE_V2, SARA);

  it('backed 75, up to 100 if her two open claims hold', () => {
    // 25 + 20 + 15 + 15: her level 5 on two competencies needing 4 adds no more than their weight.
    expect(sara.backedScore).toBe(75);
    expect(sara.upperBound).toBe(100);
  });

  it('meets the need on 4 of 6, and Arabic NLP is proven 0 of 5 with the job needing 2', () => {
    expect([sara.meetsNeed, sara.competencyCount]).toEqual([4, 6]);
    expect(of(sara, ARABIC)).toMatchObject({ proven: { level: 0, itemIds: [] }, levelNeeded: 2, claimedLevel: 4 });
  });

  it('a CV claim is proven 0, never 1 (AGENTS.md 1.6)', () => {
    expect(of(sara, COST)).toMatchObject({ proven: { level: 0 }, claimedLevel: 4, claimItemIds: ['sara-cost-claim'] });
  });

  it('confidence is Medium: 45% of the weight rests on Strong work', () => {
    // 25 + 20 of 100 proven by Strong items.
    expect(sara.confidence).toBe('Medium');
  });
});

/** The backed score of submitted work at `level` on one competency holding all the weight and needing `needed`. */
const one = (needed: number, level: number) =>
  assess(
    { versionId: 'one', competencies: [{ id: 'c', weightPercent: 100, levelNeeded: needed, type: 'mandatory' }] },
    [link('i', 'c', level, 'medium', 'submitted')],
  ).backedScore;
/** Submitted work on every competency of the Senior AI Engineer rubric, at a level set from the level each needs. */
const at = (level: (needed: number) => number) =>
  assess(
    SAE_V2,
    SAE_V2.competencies.map((c) => link(`i-${c.id}`, c.id, level(c.levelNeeded), 'medium', 'submitted')),
  );

describe('Scenario: The score is capped at the level the job needs (AIV-P1-271, 5 Dec 2026)', () => {
  // Two competencies, 50% each, both needing level 3.
  const PAIR: RubricInput = {
    versionId: 'pair',
    competencies: ['c-1', 'c-2'].map((id) => ({ id, weightPercent: 50, levelNeeded: 3, type: 'mandatory' as const })),
  };
  const pair = (first: number, second: number, provenance: Provenance = 'submitted') =>
    assess(PAIR, [
      link('i-1', 'c-1', first, provenance === 'claim' ? 'supporting' : 'medium', provenance),
      link('i-2', 'c-2', second, provenance === 'claim' ? 'supporting' : 'medium', provenance),
    ]);

  // SAFETY: mutation check: dropped `Math.min(level, c.levelNeeded)` from sixtieths -> this test and the claim test below
  // failed (B scored 117, and a claim widened "up to" past its weight)
  it('Scenario: Fit outranks depth the job did not ask for: A (3, 3) scores 100, B (5, 2) scores 83', () => {
    expect([pair(3, 3).backedScore, pair(5, 2).backedScore]).toEqual([100, 83]);
    // B's evidence still backs what it backs: both competencies proven, one short of the need.
    expect(pair(5, 2).competencies.map((c) => c.proven.level)).toEqual([5, 2]);
  });

  it('Scenario: A claim still counts zero and only widens the range, by its weight at most', () => {
    const claimed = pair(5, 5, 'claim');
    expect([claimed.backedScore, claimed.upperBound]).toEqual([0, 100]);
    const sara = assess(SAE_V2, SARA);
    // Her cost claim of level 4 where the job needs 2 adds its full 15%, never more; so does Arabic's 10%.
    expect(sara.upperBound - sara.backedScore).toBe(25);
  });

  it('a need of 1 is met in full by level 1, and a need of 5 counts each level a fifth', () => {
    expect([one(1, 1), one(1, 5), one(5, 1), one(5, 4), one(5, 5)]).toEqual([100, 100, 20, 80, 100]);
  });

  it('a half rounds up, exactly: 25% at 2 of 4 beside 0 is 12.5, shown as 13', () => {
    const rubric: RubricInput = {
      versionId: 'half',
      competencies: [
        { id: 'c-1', weightPercent: 25, levelNeeded: 4, type: 'mandatory' },
        { id: 'c-2', weightPercent: 75, levelNeeded: 3, type: 'mandatory' },
      ],
    };
    expect(assess(rubric, [link('i', 'c-1', 2, 'medium', 'submitted')]).backedScore).toBe(13);
  });

  it('Scenario: No stored score falls: for every level and need the capped share is at least the old fifth', () => {
    for (let needed = 1; needed <= 5; needed++)
      for (let level = 0; level <= 5; level++) {
        const competency = { weightPercent: 100, levelNeeded: needed };
        expect(sixtieths(competency, level) / 60, `level ${level}, need ${needed}`).toBeGreaterThanOrEqual(
          (100 * level) / 5,
        );
      }
    // And on the seeded evidence: every figure is the same or higher than under the formula before the cap.
    for (const links of [SARA, ARJUN]) {
      const result = assess(SAE_V2, links);
      expect(result.backedScore).toBeGreaterThanOrEqual(Math.round(uncappedScore(result)));
    }
  });

  it('a candidate who exactly meets every need scores 100, and work above the need adds nothing', () => {
    expect(at((needed) => needed).backedScore).toBe(100);
    expect(at(() => 5).backedScore).toBe(100);
  });

  it('a level below the need counts its share of the need: 3 of 4 on a 20% competency is 15', () => {
    const result = assess(SAE_V2, [link('i', RETRIEVAL, 3, 'medium', 'submitted')]);
    expect([result.backedScore, result.upperBound, result.missingCritical.includes(RETRIEVAL)]).toEqual([15, 15, true]);
  });

  it('the uncapped figure still tells work above the need apart, for the ranking tie-break', () => {
    expect([uncappedScore(at((needed) => needed)), uncappedScore(at(() => 5))]).toEqual([64, 100]);
  });

  it('thirds add up exactly: three competencies at 1 of 3 make 33, at 2 of 3 make 67', () => {
    const thirds: RubricInput = {
      versionId: 'thirds',
      competencies: [33, 33, 34].map((weightPercent, i) => ({
        id: `c-${i}`,
        weightPercent,
        levelNeeded: 3,
        type: 'mandatory' as const,
      })),
    };
    const all = (level: number) =>
      assess(
        thirds,
        thirds.competencies.map((c) => link(`i-${c.id}`, c.id, level, 'medium', 'submitted')),
      ).backedScore;
    expect([all(1), all(2), all(3)]).toEqual([33, 67, 100]);
  });

  it('a level needed outside 1–5 is refused', () => {
    const broken = { versionId: 'v', competencies: SAE_V2.competencies.map((c) => ({ ...c, levelNeeded: 0 })) };
    expect(() => assess(broken, [])).toThrow(RangeError);
  });
});

// AIV-P1-273: evidence stored Medium for want of a second source (a Strong link at level 5 before it) is still real
// work that counts: Medium, Candidate-submitted, at level 4.
describe('Scenario: Nobody drops out or loses a proven competency when Strong needs a second source', () => {
  const rubric = (levelNeeded: number): RubricInput => ({
    versionId: 'r',
    competencies: [
      { id: PYTHON, weightPercent: 60, levelNeeded, type: 'mandatory' },
      { id: COST, weightPercent: 40, levelNeeded: 2, type: 'desirable' },
    ],
  });
  const before = link('queue', PYTHON, 5, 'strong', 'submitted');
  const after = link('queue', PYTHON, 4, 'medium', 'submitted');

  it('a need of level 3 is still met in full, and the backed score is unchanged', () => {
    const [was, now] = [assess(rubric(3), [before]), assess(rubric(3), [after])];
    expect(now.competencies[0]?.proven).toEqual({ level: 4, itemIds: ['queue'] });
    expect([was.backedScore, now.backedScore, now.missingCritical]).toEqual([60, 60, []]);
  });

  it('where the job needs level 5 it reads short of the need, evidence to request, a fifth of the weight lower', () => {
    const [was, now] = [assess(rubric(5), [before]), assess(rubric(5), [after])];
    expect([was.backedScore, now.backedScore]).toEqual([60, 48]);
    expect(now.competencies[0]?.proven.level).toBe(4);
    expect(now.missingCritical).toEqual([PYTHON]);
  });

  it('Confidence follows Strong evidence: her own repositories alone read Low, a corroborated Strong link High', () => {
    expect([assess(rubric(3), [before]).confidence, assess(rubric(3), [after]).confidence]).toEqual(['High', 'Low']);
    expect(assess(rubric(3), [link('queue', PYTHON, 5, 'strong', 'corroborated')]).confidence).toBe('High');
  });
});

describe('Scenario: Claims count zero in the backed score', () => {
  it('a candidate with only CV claims scores 0 backed and more than 0 up to', () => {
    const claimsOnly = SAE_V2.competencies.map((c, i) => link(`claim-${i}`, c.id, 4, 'supporting', 'claim'));
    const result = assess(SAE_V2, claimsOnly);
    expect(result.backedScore).toBe(0);
    expect(result.upperBound).toBeGreaterThan(0);
    expect(result.missingCritical).toEqual([LLM, RETRIEVAL, PYTHON, PRODUCT]);
  });
});

// AIV-P1-157 (re-recorded in AIV-P1-181): the levels evidence.mapToCompetency@6 recorded for the pair of golden cases
// on one 4-competency rubric
// (packages/ai/evals/evidence.mapToCompetency/kristine-dela-cruz-described-work.yaml, lukas-schmidt-self-rating.yaml);
// copy them again when those cases are re-recorded.
describe('Scenario: Described work ranks above self-rating among CV-only candidates', () => {
  const QA: RubricInput = {
    versionId: 'qa-v1',
    competencies: ['c-e2e', 'c-api', 'c-ci', 'c-performance'].map((id) => ({
      id,
      weightPercent: 25,
      levelNeeded: 3,
      type: 'mandatory' as const,
    })),
  };
  const cvClaims = (who: string, level: number) =>
    QA.competencies.map((c) => link(`${who}-${c.id}`, c.id, level, 'supporting', 'claim'));

  it("Kristine's described work gives a higher bound than Lukas's self-ratings; both stay at 0 backed", () => {
    const kristine = assess(QA, cvClaims('kristine', 4));
    const lukas = assess(QA, cvClaims('lukas', 1));
    expect([kristine.backedScore, lukas.backedScore]).toEqual([0, 0]);
    expect([kristine.upperBound, lukas.upperBound]).toEqual([100, 33]);
  });
});

describe('Scenario: A new claim moves only the range', () => {
  it("Arjun's backed score stays when a claim for Arabic NLP arrives; only the upper bound rises", () => {
    const before = assess(SAE_V2, ARJUN);
    const after = assess(SAE_V2, [...ARJUN, link('arjun-arabic-claim', ARABIC, 3, 'claim', 'claim')]);
    expect([before.backedScore, before.upperBound]).toEqual([70, 85]);
    expect(after.backedScore).toBe(before.backedScore);
    expect(after.upperBound).toBe(95);
  });

  // SAFETY: mutation check: counted claim links in the proven level (counts() returning true) -> this test failed
  it('property: adding any item that does not count never changes the backed score or any proven field', () => {
    let seed = 7;
    const next = () => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
    const pick = <T>(list: readonly T[]) => list[Math.floor(next() * list.length)] as T;
    const level = () => Math.floor(next() * 6);
    const ids = SAE_V2.competencies.map((c) => c.id);
    for (let run = 0; run < 500; run++) {
      const evidence = Array.from({ length: Math.floor(next() * 8) }, (_, i) =>
        link(`e${run}-${i}`, pick(ids), level(), pick(STRENGTHS), pick(PROVENANCES)),
      ).filter(
        (l) => !['claim', 'awaiting-defence'].includes(l.provenance) || ['supporting', 'claim'].includes(l.strength),
      );
      const before = assess(SAE_V2, evidence);
      const extras = [
        link(`c${run}`, pick(ids), level(), pick(['supporting', 'claim'] as const), 'claim'),
        link(`d${run}`, pick(ids), level(), pick(['supporting', 'claim'] as const), 'awaiting-defence'),
        link(`x${run}`, pick(ids), level(), pick(STRENGTHS), 'contradictory'),
        link(`u${run}`, pick(ids), level(), 'supporting', 'submitted'),
      ];
      for (const added of extras) {
        expect(counts(added)).toBe(false);
        const after = assess(SAE_V2, [...evidence, added]);
        expect(proven(after)).toEqual(proven(before));
        expect(after.upperBound).toBeGreaterThanOrEqual(before.upperBound);
      }
    }
  });
});

describe('what counts as proven', () => {
  it.each([
    ['strong', 'corroborated', true],
    ['strong', 'submitted', true],
    ['medium', 'submitted', true],
    ['medium', 'contradictory', false],
    ['strong', 'awaiting-defence', false],
    ['supporting', 'corroborated', true],
    ['supporting', 'submitted', false],
    ['supporting', 'claim', false],
    ['claim', 'claim', false],
    ['claim', 'corroborated', false],
  ] as const)('%s and %s: %s', (strength, provenance, expected) => {
    expect(counts({ strength, provenance })).toBe(expected);
  });

  it('a level outside 0–5 is refused', () => {
    expect(() => assess(SAE_V2, [link('x', LLM, 6, 'strong', 'corroborated')])).toThrow(RangeError);
  });

  it('links to a competency outside the rubric version are ignored', () => {
    expect(assess(SAE_V2, [link('x', 'other-job-competency', 5, 'strong', 'corroborated')]).backedScore).toBe(0);
  });
});

describe('contradicted evidence and the range', () => {
  it('a contradicted item widens nothing: neither the claimed level nor the claim items', () => {
    const result = assess(SAE_V2, [link('x', ARABIC, 5, 'medium', 'contradictory')]);
    expect(of(result, ARABIC)).toMatchObject({ proven: { level: 0 }, claimedLevel: 0, claimItemIds: [] });
    expect(result.upperBound).toBe(0);
  });
});

describe('Scenario: Every non-zero level cites evidence', () => {
  it('each competency proven above 0 lists at least one item id, sorted', () => {
    const result = assess(SAE_V2, [...SARA, link('sara-second', LLM, 4, 'medium', 'submitted')]);
    for (const c of result.competencies) if (c.proven.level > 0) expect(c.proven.itemIds.length).toBeGreaterThan(0);
    expect(of(result, LLM)?.proven.itemIds).toEqual(['sara-merchant', 'sara-second']);
  });

  it('a counting item at level 0 proves nothing and is not cited', () => {
    expect(of(assess(SAE_V2, [link('x', LLM, 0, 'strong', 'corroborated')]), LLM)?.proven).toEqual({
      level: 0,
      itemIds: [],
    });
  });
});

describe('Scenario Outline: Confidence follows how much weight rests on strong evidence', () => {
  it.each([
    [0.7, 'High'],
    [0.4, 'Medium'],
    [0.1, 'Low'],
  ] as const)('%s of the weight backed by Strong evidence is %s', (share, confidence) => {
    expect(confidenceFor(share)).toBe(confidence);
  });

  // SAFETY: mutation check: counted any cited Strong item instead of one at the proven level -> this test failed (Medium)
  it('a weak Strong item beside a stronger Medium one does not make the competency Strong-backed', () => {
    const mixed = [
      link('m', LLM, 5, 'medium', 'submitted'),
      link('s', LLM, 1, 'strong', 'corroborated'),
      link('s2', RETRIEVAL, 1, 'strong', 'corroborated'),
      link('r', RETRIEVAL, 5, 'medium', 'submitted'),
      link('p', PYTHON, 5, 'medium', 'submitted'),
    ];
    expect(assess(SAE_V2, mixed).confidence).toBe('Low');
  });

  it('end to end: Strong work on 70% of the weight is High', () => {
    // 25 + 20 + 15 + 10 = 70 by Strong items.
    const strong = [LLM, RETRIEVAL, PYTHON, ARABIC].map((id) => link(`s-${id}`, id, 3, 'strong', 'corroborated'));
    expect(assess(SAE_V2, strong).confidence).toBe('High');
  });
});

describe('Scenario: Same input, same output', () => {
  it('assessing twice, or with the links in another order, gives identical results', () => {
    expect(assess(SAE_V2, SARA)).toEqual(assess(SAE_V2, SARA));
    expect(assess(SAE_V2, SARA.toReversed())).toEqual(assess(SAE_V2, SARA));
  });
});

describe('verifiedScore (AIV-P1-263)', () => {
  it('counts only corroborated links that count: submitted work is backed but never verified', () => {
    const sara = assess(SAE_V2, SARA);
    // Backed 25 + 20 + 15 (submitted Python) + 15; verified leaves the submitted Python out.
    expect(sara.backedScore).toBe(75);
    // SAFETY: mutation check: verifiedLevel counted `submitted` links -> this test failed (75 for 60).
    expect(verifiedScore(sara)).toBe(60);
    expect(of(sara, PYTHON)?.verifiedLevel).toBe(0);
    expect(verifiedScore(assess(SAE_V2, ARJUN))).toBe(15);
  });

  it('never counts a claim, a contradicted or an awaiting-defence link, even corroborated', () => {
    const links = [
      link('c1', LLM, 5, 'claim', 'corroborated'),
      link('c2', RETRIEVAL, 5, 'strong', 'contradictory'),
      link('c3', COST, 4, 'strong', 'awaiting-defence'),
      link('c4', PRODUCT, 4, 'supporting', 'claim'),
    ];
    // SAFETY: mutation check: verifiedLevel read every corroborated link, not only those that count -> this test failed.
    expect(verifiedScore(assess(SAE_V2, links))).toBe(0);
  });

  it('is not yet available for a result stored before verified levels were kept', () => {
    expect(verifiedScore(withoutVerified(assess(SAE_V2, SARA)))).toBeNull();
    expect(verifiedScore({ competencies: [] })).toBeNull();
  });
});
