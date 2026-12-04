import { createAiClient, fakeProvider, memoryTokenBudget } from '@credalent/ai';
import type { EvidenceItemView, Provenance, SourceKind, Strength } from '@credalent/evidence';
import type { Tx } from '@credalent/db';
import { describe, expect, it, vi } from 'vitest';
import { assess } from '../domain/assess.ts';
import { NEXT_STEPS, QA_PACK } from '../domain/firstPass.ts';
import type { StoredAssessment } from './assessment.ts';
import { runFirstPass, type FirstPass, type FirstPassPorts, type FirstPassRubric } from './firstPass.ts';

// Feature: First pass on new applications (AIV-P1-020). The demo applicants of the Inbox artboard, synthetic only
// (docs/00-product/personas.md).
const tx = {} as Tx;
const day = new Date('2026-11-25T08:00:00.000Z');
const rubric = (id: string, packKey: string, names: [string, string, number][]): FirstPassRubric => ({
  id,
  competencies: names.map(([cid, name, weightPercent]) => ({
    id: cid,
    name,
    weightPercent,
    levelNeeded: 3,
    type: 'mandatory' as const,
    packKey,
  })),
});
const QA = rubric('qa-v1', QA_PACK, [
  ['q-auto', 'Test automation', 40],
  ['q-ci', 'CI and test infrastructure', 30],
  ['q-debug', 'Defect investigation', 30],
]);
const AI = rubric('ai-v1', 'ai_llm_engineering', [
  ['a-llm', 'LLM systems in production', 40],
  ['a-retr', 'Retrieval and evaluation', 35],
  ['a-py', 'Python service engineering', 25],
]);
const BACKEND = rubric('be-v1', 'software_engineering', [
  ['b-dist', 'Distributed systems', 40],
  ['b-api', 'API design', 30],
  ['b-data', 'Data modelling', 30],
]);

const item = (
  id: string,
  kind: SourceKind,
  excerpt: string,
  strength: Strength,
  provenance: Provenance,
  competencyIds: string[],
): EvidenceItemView => ({
  id,
  workspaceId: 'w1',
  sourceId: `src-${id}`,
  candidateId: 'person',
  excerpt,
  excerptSpan: null,
  provenance,
  strength,
  limit: 'Shows the work, not who reviewed it.',
  synthetic: true,
  createdAt: day,
  source: {
    id: `src-${id}`,
    workspaceId: 'w1',
    candidateId: 'person',
    kind,
    label: kind === 'cv' ? 'CV' : id,
    url: null,
    blobFileId: null,
    capturedAt: day,
    checkedAt: null,
    checkMethod: null,
    textFingerprint: null,
    via: null,
    synthetic: true,
    createdAt: day,
  },
  competencies: competencyIds.map((competencyId) => ({ jobId: 'job', competencyId, level: 4 })),
});
const cv = (id: string, excerpt: string, competencyIds: string[]) =>
  item(id, 'cv', excerpt, 'supporting', 'claim', competencyIds);

const APPLICANTS: Record<string, { rubric: FirstPassRubric; evidence: EvidenceItemView[] }> = {
  'Fatima Al Hammadi': {
    rubric: QA,
    evidence: [
      item('checkout-e2e', 'repository', '148 of 171 test cases in checkout-e2e', 'strong', 'corroborated', [
        'q-auto',
        'q-ci',
      ]),
      item('triage', 'document', 'Bug triage write-up for the payments flow', 'medium', 'submitted', ['q-debug']),
    ],
  },
  'Sneha Iyer': {
    rubric: AI,
    evidence: [
      item('rag', 'repository', 'RAG repository with an evaluation set', 'medium', 'submitted', ['a-retr', 'a-py']),
      cv('sneha-cv', 'Ran the assistant in production', ['a-llm']),
    ],
  },
  'Mark Reyes': {
    rubric: QA,
    evidence: [
      item('bugs', 'document', 'Detailed bug reports for the booking app', 'medium', 'submitted', ['q-debug', 'q-ci']),
      cv('mark-cv', 'Automated regression tests', ['q-auto']),
    ],
  },
  'Youssef Aziz': {
    rubric: BACKEND,
    evidence: [
      item('api-note', 'document', 'Design note for the order service API', 'medium', 'submitted', ['b-api']),
      cv('youssef-cv', 'Scaled the order platform', ['b-dist', 'b-data']),
    ],
  },
  'Paolo Garcia': {
    rubric: AI,
    evidence: [cv('paolo-cv', 'Built a support assistant on a retrieval pipeline', ['a-llm', 'a-retr', 'a-py'])],
  },
};

// The first pass reads the evidence, not the snapshot's levels: the snapshot only names the result.
const resultOf = (r: FirstPassRubric): StoredAssessment => ({
  ...assess({ versionId: r.id, competencies: r.competencies }, []),
  id: `result-${r.id}`,
  workspaceId: 'w1',
  candidateId: 'person',
  jobId: 'job',
  assessedAt: day,
});

function harness(ai?: FirstPassPorts['ai'], submitted = false) {
  const rows = new Map<string, FirstPass>();
  const ports: FirstPassPorts = {
    firstPassFor: () => ({
      has: async (_w, resultId) => rows.has(resultId),
      put: async ({ workspaceId: _w, createdAt: _c, ...row }) => void rows.set(row.resultId, row),
      latest: async () => null,
      latestForJob: async () => [],
    }),
    ai,
    identifiersOf: async () => ({ names: ['Synthetic Applicant'], emails: [], phones: [] }),
    submittedToClient: async () => submitted,
    now: () => day,
  };
  const run = async (name: keyof typeof APPLICANTS) => {
    const { rubric: r, evidence } = APPLICANTS[name] ?? { rubric: AI, evidence: [] };
    const result = resultOf(r);
    await runFirstPass(ports, tx, 'w1', { result, rubric: r, evidence });
    return rows.get(result.id);
  };
  return { run, rows };
}

const aiWith = (completion: string, failures?: number[]) => {
  const provider = fakeProvider({ completion, ...(failures && { failures }) });
  const spy = vi.fn(provider.languageModel);
  return {
    spy,
    ai: createAiClient({ provider: { ...provider, languageModel: spy }, budget: memoryTokenBudget() }),
  };
};

describe('Scenario Outline: First-pass results for the demo applicants', () => {
  const outline: [keyof typeof APPLICANTS, number, string][] = [
    ['Fatima Al Hammadi', 3, 'assess_fully'],
    ['Sneha Iyer', 2, 'assess_fully'],
    ['Mark Reyes', 2, 'request_work_sample'],
    ['Youssef Aziz', 1, 'request_evidence'],
    ['Paolo Garcia', 0, 'request_evidence'],
  ];
  it.each(outline)('%s: %i of 3 must-haves backed, next step %s', async (name, backed, next) => {
    const pass = await harness().run(name);
    expect(pass).toMatchObject({ backed, nextStep: next });
    expect(pass?.mustHaves).toHaveLength(3);
  });

  it('a QA application with automation code in a repository is not asked for a work sample; already submitted is checked first', async () => {
    expect((await harness().run('Fatima Al Hammadi'))?.nextStep).toBe('assess_fully');
    expect((await harness(undefined, true).run('Fatima Al Hammadi'))?.nextStep).toBe('check_before_acting');
  });
});

describe('What it rests on', () => {
  // SAFETY: mutation check: replaced `cvOnly ? CV_ONLY :` with `false ? CV_ONLY :` (the model for everyone) -> this test failed
  it('Scenario: Claims count zero: a CV only reads "CV only. Every must-have rests on a claim." with no model call', async () => {
    const { ai, spy } = aiWith('{}');
    const pass = await harness(ai).run('Paolo Garcia');
    expect(pass).toMatchObject({ backed: 0, restsOn: { source: 'cv_only' } });
    expect(spy).not.toHaveBeenCalled();
  });

  it('Scenario: Every "what it rests on" sentence cites its source: the quoted phrase links to the repository item', async () => {
    const line = "148 of 171 test cases in checkout-e2e are the candidate's.";
    const { ai } = aiWith(
      // Every figure of the line is in its quote, "e2e" too (figuresQuoted).
      JSON.stringify({
        restsOn: { text: line, citations: [{ sourceId: 'S1', quote: '148 of 171 test cases in checkout-e2e' }] },
      }),
    );
    expect((await harness(ai).run('Fatima Al Hammadi'))?.restsOn).toEqual({
      source: 'ai',
      text: line,
      claim: false,
      citations: [{ itemId: 'checkout-e2e', quote: '148 of 171 test cases in checkout-e2e', start: 0, end: 37 }],
    });
  });

  it('a line citing a source it was not given, or a figure it does not quote, is not stored; the counts still are', async () => {
    const unknown = JSON.stringify({ restsOn: { text: 'A repository.', citations: [{ sourceId: 'S9', quote: 'x' }] } });
    const invented = JSON.stringify({
      restsOn: {
        text: '200 test cases are hers.',
        citations: [{ sourceId: 'S1', quote: 'test cases in checkout-e2e' }],
      },
    });
    for (const answer of [unknown, invented])
      expect(await harness(aiWith(answer).ai).run('Fatima Al Hammadi')).toMatchObject({ backed: 3, restsOn: null });
  });

  // SAFETY: mutation check: replaced `if (!unusable(error)) throw error;` with `throw error;` -> this test failed
  it('Scenario: AI failure: the backed count still shows and "What it rests on" is not available yet', async () => {
    const pass = await harness(aiWith('{}', [503, 503, 503]).ai).run('Sneha Iyer');
    expect(pass).toMatchObject({ backed: 2, nextStep: 'assess_fully', restsOn: null });
    expect((await harness().run('Sneha Iyer'))?.restsOn).toBeNull();
  });

  it('runs once per stored result: a redelivery calls no model and stores nothing new', async () => {
    const { ai, spy } = aiWith(
      JSON.stringify({
        restsOn: {
          text: 'RAG repository with an evaluation set. Production use is a claim.',
          citations: [
            { sourceId: 'S1', quote: 'RAG repository' },
            { sourceId: 'S2', quote: 'Ran the assistant in production' },
          ],
        },
      }),
    );
    const h = harness(ai);
    expect(await h.run('Sneha Iyer')).toMatchObject({
      restsOn: { source: 'ai', citations: [{ itemId: 'rag' }, { itemId: 'sneha-cv' }] },
    });
    await h.run('Sneha Iyer');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(h.rows.size).toBe(1);
  });
});

it('Scenario: The first pass never rejects: no next step rejects, closes or advances anyone', () => {
  expect(NEXT_STEPS.filter((s) => /reject|close|advance|hire/.test(s))).toEqual([]);
});
