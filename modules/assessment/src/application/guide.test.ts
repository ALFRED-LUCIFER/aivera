import { createAiClient, fakeProvider, memoryTokenBudget } from '@credalent/ai';
import type { EvidenceItemView } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { assess } from '../domain/assess.ts';
import type { StoredAssessment } from './assessment.ts';
import { draftGuide, type GuidePorts } from './guide.ts';

// Feature: Interview guide from evidence gaps (AIV-P2-003). Synthetic cast only (docs/00-product/personas.md).
// Daniel Novak on Senior AI Engineer; Sara Al Qahtani's "I cannot share this" answer on Arabic and bilingual NLP.
const JOB = 'job-sae';
const day = new Date('2026-11-25T08:00:00.000Z');
const ROWS: [string, string, number][] = [
  ['c-retrieval', 'Retrieval and evaluation', 25],
  ['c-llm', 'LLM systems in production', 20],
  ['c-pipelines', 'Data pipelines', 15],
  ['c-cost', 'Cost and reliability', 15],
  ['c-arabic', 'Arabic and bilingual NLP', 10],
];
const RUBRIC = {
  versionId: 'rubric-v2',
  competencies: ROWS.map(([id, , weightPercent]) => ({
    id,
    weightPercent,
    levelNeeded: 3,
    type: 'mandatory' as const,
  })),
};
const item = (
  id: string,
  competencyId: string,
  excerpt: string,
  strength: EvidenceItemView['strength'],
  provenance: EvidenceItemView['provenance'],
  level: number,
): EvidenceItemView =>
  ({
    id,
    excerpt,
    provenance,
    strength,
    limit: 'A claim until a document or a second source supports it.',
    source: { kind: provenance === 'corroborated' ? 'repository' : 'cv' },
    competencies: [{ jobId: JOB, competencyId, level }],
  }) as EvidenceItemView;
const CLAIM = 'raised answer accuracy from 71% to 88%';
const ARABIC = 'I built a 600-question evaluation set in Gulf Arabic';
const EVIDENCE = [
  item('e-accuracy', 'c-retrieval', CLAIM, 'supporting', 'claim', 4),
  item('e-llm', 'c-llm', 'assistant-api: authored 300 of 340 commits.', 'strong', 'corroborated', 5),
  item('e-pipelines', 'c-pipelines', 'Built nightly batch pipelines.', 'strong', 'corroborated', 4),
  item('e-cost', 'c-cost', 'cut cost per request by 40%', 'supporting', 'claim', 4),
  // "To check in interview": the candidate chose "I cannot share this" (AIV-P1-042), Claim only.
  item('e-arabic', 'c-arabic', ARABIC, 'claim', 'awaiting-defence', 4),
];
const SNAPSHOT: StoredAssessment = {
  ...assess(
    RUBRIC,
    EVIDENCE.map((e) => ({
      itemId: e.id,
      competencyId: e.competencies[0]?.competencyId ?? '',
      level: e.competencies[0]?.level ?? 0,
      strength: e.strength,
      provenance: e.provenance,
    })),
  ),
  id: 'r1',
  workspaceId: 'w1',
  candidateId: 'daniel',
  jobId: JOB,
  assessedAt: day,
};

const q = (text: string, sourceId: string, quote: string) => ({
  text,
  strongAnswer: 'Names the question set and how answers were graded.',
  weakAnswer: 'Cannot say which questions the figure was measured on.',
  citations: [{ sourceId, quote }],
});
const task = (sourceId: string, quote: string) => ({
  scenario: 'A support assistant answers 200 made-up questions. Design how you would grade its answers.',
  minutes: 15,
  aiPolicy: 'allowed_with_disclosure',
  citations: [{ sourceId, quote }],
});
const HOW = 'How was the 71% measured, on which questions, and who built that set?';
// C1 Retrieval (S1), C2 Cost (S2), C3 Arabic (S3); the notes come after the evidence.
const ANSWER = {
  gaps: [
    {
      competencyId: 'C1',
      description: 'In this part you will walk us through how you measured answer quality.',
      questions: [q(HOW, 'S1', CLAIM), q('What changed accuracy from 71% to 88%?', 'S1', 'from 71% to 88%')],
      liveTask: task('S1', CLAIM),
    },
    {
      competencyId: 'C2',
      description: 'In this part you will walk us through how you worked on cost per request.',
      questions: [
        q('How did you measure the 40% cut?', 'S2', '40%'),
        q('Which change cut the cost?', 'S2', 'cut cost'),
      ],
      liveTask: null,
    },
    {
      competencyId: 'C3',
      description: 'In this part you will walk us through an Arabic evaluation set.',
      questions: [
        q('Walk through the Gulf Arabic evaluation set', 'S3', 'evaluation set in Gulf Arabic'),
        q('How were the 600 questions written?', 'S3', '600-question'),
      ],
      liveTask: null,
    },
  ],
};

function ports(over: Partial<GuidePorts> = {}, answer: object = ANSWER) {
  const prompts: string[] = [];
  const real = createAiClient({
    provider: fakeProvider({ completion: JSON.stringify(answer) }),
    budget: memoryTokenBudget(),
    sleep: async () => {},
  });
  // Each request as the client is asked for it: the prompt and its sources, before the client's own retry.
  const ai: GuidePorts['ai'] = {
    generateStructured: (input) => (prompts.push(JSON.stringify(input)), real.generateStructured(input)),
  };
  const p: GuidePorts = {
    latest: async () => SNAPSHOT,
    approvedRubric: async () => ({
      id: 'rubric-v2',
      competencies: ROWS.map(([id, name]) => ({ id, name, evidenceExpected: `${name}: what they built.` })),
    }),
    evidence: async () => EVIDENCE,
    changes: async () => [{ competencyId: 'c-retrieval', text: 'The evaluation set and how answers were graded.' }],
    jobOf: async () => ({ title: 'Senior AI Engineer', domainPack: null }),
    identifiersOf: async () => ({ names: ['Daniel Novak'], emails: [], phones: [] }),
    ai,
    ...over,
  };
  return { p, prompts };
}
const ALL = ROWS.map(([id]) => id);
const draft = (p: GuidePorts, competencyIds = ALL) =>
  draftGuide(p, {} as never, 'w1', { candidateId: 'daniel', jobId: JOB, competencyIds });

describe('draftGuide (AIV-P2-003)', () => {
  it('Scenario: the guide covers the gaps, heaviest first, at most 3, never checked work', async () => {
    const { p, prompts } = ports();
    const guide = await draft(p);
    expect(guide.status).toBe('ready');
    if (guide.status !== 'ready') return;
    expect(guide.promptVersion).toBe('interviews.generateGuide@1');
    expect(guide.gaps.map((g) => g.competencyId)).toEqual(['c-retrieval', 'c-cost', 'c-arabic']);
    expect(guide.gaps[0]?.questions[0]).toMatchObject({
      text: HOW,
      citations: [{ itemId: 'e-accuracy', quote: CLAIM }],
    });
    expect(guide.gaps[0]?.liveTask?.citations).toEqual([{ itemId: 'e-accuracy', quote: CLAIM }]);
    expect(guide.gaps[1]?.liveTask).toBeNull();
    // The "What would change this" list reaches the model, in a source block, never in the prompt itself.
    expect(prompts[0]).toContain('Would change this: The evaluation set and how answers were graded.');
    expect(prompts[0]).not.toContain('LLM systems in production');
  });

  it("only the interview's own competencies that are gaps", async () => {
    const guide = await draft(ports({}, { gaps: [ANSWER.gaps[0]] }).p, ['c-retrieval', 'c-llm']);
    expect(guide.status === 'ready' && guide.gaps.map((g) => g.competencyId)).toEqual(['c-retrieval']);
  });

  // Carried over from AIV-P1-042: Sara's "I cannot share this" answer becomes the guide's probe, citing her claim.
  it('Scenario: an "I cannot share this" answer becomes a probe in the guide', async () => {
    const { p, prompts } = ports();
    const guide = await draft(p);
    const arabic = guide.status === 'ready' ? guide.gaps.find((g) => g.competencyId === 'c-arabic') : undefined;
    expect(arabic?.probe).toBe('Walk through the Gulf Arabic evaluation set');
    expect(arabic?.questions[0]?.citations).toEqual([{ itemId: 'e-arabic', quote: 'evaluation set in Gulf Arabic' }]);
    expect(guide.status === 'ready' && guide.gaps[0]?.probe).toBeNull();
    expect(prompts[0]).toContain('Cannot share: C3.');
  });

  it('Scenario: candidate with no gaps: no model call', async () => {
    const { p, prompts } = ports();
    expect(await draft(p, ['c-llm', 'c-pipelines'])).toEqual({ status: 'no_gaps' });
    expect(prompts).toHaveLength(0);
  });

  it('a structure rule broken twice marks the guide failed with the rule name only', async () => {
    const long = {
      gaps: [{ ...ANSWER.gaps[0], description: Array(58).fill('work').join(' ') }, ...ANSWER.gaps.slice(1)],
    };
    const { p, prompts } = ports({}, long);
    expect(await draft(p)).toEqual({ status: 'failed', reason: 'description_too_long' });
    // One request here; the client asks once more itself (packages/ai interviews.generateGuide.test.ts).
    expect(prompts).toHaveLength(1);
  });

  it('no model, or no snapshot on the approved rubric, is a failed guide', async () => {
    expect(await draft(ports({ ai: undefined }).p)).toEqual({ status: 'failed', reason: 'no_model' });
    expect(await draft(ports({ latest: async () => null }).p)).toEqual({ status: 'failed', reason: 'not_assessed' });
  });

  // Her backed score for the competency stays 0 until a scorecard records it: "To check in interview" counts zero
  // (SAFETY tested in modules/evidence/src/domain/mapping.test.ts and the claims-never-count property in assess.test.ts).
  it('"To check in interview" adds nothing to the backed score, and drafting changes no snapshot', async () => {
    const arabic = SNAPSHOT.competencies.find((c) => c.competencyId === 'c-arabic');
    expect(arabic?.proven.level).toBe(0);
    const before = JSON.stringify(SNAPSHOT);
    await draft(ports().p);
    expect(JSON.stringify(SNAPSHOT)).toBe(before);
  });
});
