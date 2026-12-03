import { MockLanguageModelV4 } from 'ai/test';
import { describe, expect, it } from 'vitest';
import { InvalidCitation, SchemaMismatch, schemaRules } from '../citations.ts';
import { createAiClient, memoryTokenBudget } from '../client.ts';
import { fakeProvider } from '../providers.ts';
import {
  generateGuideRequest,
  generateGuideSchema,
  GENERATE_GUIDE_VERSION,
  judgesCandidate,
} from './interviews.generateGuide.ts';

// Feature: Interview guide from evidence gaps, grounded in the job's domain (AIV-P2-003). Synthetic cast only
// (docs/00-product/personas.md).

const workspaceId = '0190d4a2-0000-7000-8000-000000000001';
const wordsOf = (n: number) => Array.from({ length: n }, () => 'work').join(' ');
const CV = 'Daniel Novak raised answer accuracy from 71% to 88% on the support assistant.';
const QUOTE = 'raised answer accuracy from 71% to 88%';

const question = (more: object = {}) => ({
  text: 'How was the 71% measured, on which questions, and who built that set?',
  strongAnswer: 'Names the question set, how answers were graded and who built it.',
  weakAnswer: 'Cannot say which questions the 71% was measured on.',
  citations: [{ sourceId: 'S1', quote: QUOTE }],
  ...more,
});
const guideGap = (more: object = {}) => ({
  competencyId: 'C1',
  description: 'In this part you will walk us through how you measured answer quality on a support assistant.',
  questions: [question(), question({ text: 'Which grading rules did you use for the evaluation set?' })],
  liveTask: {
    scenario: 'A support assistant answers 200 made-up questions. Design how you would grade its answers.',
    minutes: 15,
    aiPolicy: 'not_allowed',
    citations: [{ sourceId: 'S1', quote: QUOTE }],
  },
  ...more,
});
const rulesOf = (gap: object, cannotShare = false) => {
  const parsed = generateGuideSchema([{ id: 'C1', citable: ['S1'], notes: ['S2'], cannotShare }]).safeParse({
    gaps: [gap],
  });
  return parsed.success ? [] : schemaRules(parsed.error.issues);
};

const GAP = {
  id: 'C1',
  name: 'Retrieval and evaluation',
  meaning: 'Eval sets and retrieval metrics they built, and how they changed decisions.',
  levelNeeded: 4,
  provenLevel: 0,
  claimedLevel: 4,
  sources: [
    { id: 'item-cv', evidence: 'supporting, claim' },
    { id: 'notes:c1', evidence: 'notes on this evidence, never cited', notes: true },
  ],
  cannotShare: false,
};
const SOURCES = [
  { id: 'item-cv', kind: 'cv' as const, text: CV },
  {
    id: 'notes:c1',
    kind: 'document' as const,
    text: 'Would change this: the evaluation set and how answers were graded.',
  },
];

/** The client over a model that answers each completion in turn, keeping each prompt it was sent. */
function asked(completions: object[]) {
  const prompts: string[] = [];
  const ai = createAiClient({
    budget: memoryTokenBudget(),
    provider: {
      ...fakeProvider(),
      languageModel: (deployment) =>
        new MockLanguageModelV4({
          provider: 'fake',
          modelId: deployment,
          doGenerate: async ({ prompt }) => {
            prompts.push(JSON.stringify(prompt));
            const completion = completions[Math.min(prompts.length - 1, completions.length - 1)];
            return {
              content: [{ type: 'text', text: JSON.stringify(completion) }],
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 10, noCache: undefined, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 10, text: 10, reasoning: 0 },
              },
              warnings: [],
            };
          },
        }),
    },
  });
  const answer = ai.generateStructured({
    ...generateGuideRequest({ title: 'Senior AI Engineer', domainPack: null }, [GAP], SOURCES),
    workspaceId,
    identifiers: { names: ['Daniel Novak'], emails: [], phones: [] },
  });
  return { answer, prompts };
}

describe('interviews.generateGuide schema (AIV-P2-003)', () => {
  it('accepts a gap with a description, two cited questions and a cited live task, or no live task', () => {
    expect(GENERATE_GUIDE_VERSION).toBe('interviews.generateGuide@1');
    expect(rulesOf(guideGap())).toEqual([]);
    expect(rulesOf(guideGap({ liveTask: null }))).toEqual([]);
  });

  // Scenario Outline: Question structure rules are enforced. Each rule's name, never output, is what telemetry records.
  // SAFETY: mutation check: removed the description_judgement refine -> the "backed score" row failed (it parsed)
  it.each([
    [
      'a question of 34 words',
      guideGap({ questions: [question({ text: wordsOf(34) }), question()] }),
      'gaps.0.questions.0.text:question_too_long',
    ],
    [
      'the question "Did you build the evaluation set?"',
      guideGap({ questions: [question({ text: 'Did you build the evaluation set?' }), question()] }),
      'gaps.0.questions.0.text:question_not_open',
    ],
    [
      'a candidate-facing description of 58 words',
      guideGap({ description: wordsOf(58) }),
      'gaps.0.description:description_too_long',
    ],
    [
      'a candidate-facing description containing "backed score"',
      guideGap({ description: 'Your backed score here is low, so we ask about evaluation.' }),
      'gaps.0.description:description_judgement',
    ],
  ])('%s is refused as its rule', (_, gap, reason) => {
    expect(rulesOf(gap)).toEqual([reason]);
  });

  it.each([
    'You hold a claim we could not check.',
    'This part covers a gap in your record.',
    'Your strength here is unproven.',
  ])('%j judges the candidate', (text) => expect(judgesCandidate(text)).toBe(true));

  it('a live task over 120 words, under 5 or over 20 minutes, or with another policy is refused', () => {
    const task = guideGap().liveTask;
    expect(rulesOf(guideGap({ liveTask: { ...task, scenario: wordsOf(121) } }))).toEqual([
      'gaps.0.liveTask.scenario:task_too_long',
    ]);
    expect(rulesOf(guideGap({ liveTask: { ...task, minutes: 4 } }))).toEqual(['gaps.0.liveTask.minutes:too_small']);
    expect(rulesOf(guideGap({ liveTask: { ...task, minutes: 21 } }))).toEqual(['gaps.0.liveTask.minutes:too_big']);
    expect(rulesOf(guideGap({ liveTask: { ...task, aiPolicy: 'allowed' } }))).toEqual([
      'gaps.0.liveTask.aiPolicy:invalid_value',
    ]);
  });

  it("a live task citing its gap's notes is refused", () => {
    const task = { ...guideGap().liveTask, citations: [{ sourceId: 'S2', quote: 'the evaluation set' }] };
    expect(rulesOf(guideGap({ liveTask: task }))).toEqual(['gaps.0.liveTask.citations.0.sourceId:citation_not_gap']);
  });

  // Carried over from AIV-P1-042: an "I cannot share this" answer becomes a probe, the gap's first question.
  // SAFETY: mutation check: removed the probe_missing check -> this test failed (the answer parsed)
  it('a "Cannot share" gap whose first question is no "Walk through" probe is refused', () => {
    expect(rulesOf(guideGap(), true)).toEqual(['gaps.0.questions.0.text:probe_missing']);
    const probe = question({ text: 'Walk through the Gulf Arabic evaluation set' });
    expect(rulesOf(guideGap({ questions: [probe, question()] }), true)).toEqual([]);
  });
});

describe('interviews.generateGuide request', () => {
  it("the prompt carries the competency's meaning and the domain pack, and names a Cannot share gap", () => {
    const request = generateGuideRequest(
      { title: 'Senior Product Manager, Payments', domainPack: 'Payments and fintech' },
      [{ ...GAP, cannotShare: true }],
      SOURCES,
    );
    expect(request.task).toBe('interviews.generateGuide');
    expect(request.prompt).toContain('Domain pack: Payments and fintech');
    expect(request.prompt).toContain(GAP.meaning);
    expect(request.prompt).toContain('Cannot share: C1.');
    expect('dropInvalidCitations' in request).toBe(false);
  });

  it('accepts a guide whose every citation quotes a source it was given', async () => {
    const { answer } = asked([{ gaps: [guideGap()] }]);
    const guide = await answer;
    expect(guide.gaps[0]?.questions).toHaveLength(2);
    expect(guide.gaps[0]?.liveTask?.citations[0]?.sourceId).toBe('item-cv');
  });

  // Scenario: Output citing unknown evidence is refused: rejected, asked for once more, then the call throws.
  // SAFETY: mutation check: set dropInvalidCitations true in generateGuideRequest -> this test failed (it resolved)
  it('a question or a live task citing a source it was not given is refused after one more request', async () => {
    const unknown = { ...guideGap().liveTask, citations: [{ sourceId: 'S9', quote: QUOTE }] };
    const { answer, prompts } = asked([{ gaps: [guideGap({ liveTask: unknown })] }]);
    await expect(answer).rejects.toBeInstanceOf(InvalidCitation);
    expect(prompts).toHaveLength(2);
  });

  it('a structure rule broken twice throws SchemaMismatch with the rule name only', async () => {
    const { answer, prompts } = asked([{ gaps: [guideGap({ description: wordsOf(58) })] }]);
    const error = await answer.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SchemaMismatch);
    expect((error as SchemaMismatch).rules).toEqual(['gaps.0.description:description_too_long']);
    expect(prompts).toHaveLength(2);
  });
});
