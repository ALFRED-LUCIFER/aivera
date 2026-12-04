import { describe, expect, it, vi } from 'vitest';
import type { Interview } from '../domain/interview.ts';
import { generateGuide, type GuidePorts, type GuideStore, type StoredGuide } from './guide.ts';

// Feature: Interview guide from evidence gaps (AIV-P2-003): the worker job. Synthetic cast only.
const at = new Date('2026-11-15T08:00:00.000Z');
const INTERVIEW = {
  id: 'i1',
  workspaceId: 'w1',
  candidateId: 'daniel',
  jobId: 'job-sae',
  round: 1,
  status: 'scheduled',
  competencyIds: ['c-retrieval', 'c-cost', 'c-llm'],
} as unknown as Interview;
const gap = (competencyId: string) => ({
  competencyId,
  description: 'In this part you will walk us through how you measured answer quality.',
  questions: [
    {
      text: 'How was the 71% measured, on which questions, and who built that set?',
      strongAnswer: 'Names the set.',
      weakAnswer: 'Cannot say.',
      citations: [{ itemId: 'e-accuracy', quote: 'raised answer accuracy from 71% to 88%' }],
    },
  ],
  liveTask: null,
  probe: null,
});
const READY = {
  status: 'ready',
  promptVersion: 'interviews.generateGuide@1',
  gaps: [gap('c-retrieval'), gap('c-cost')],
};

function setup(draft: unknown = READY, interview: Interview | null = INTERVIEW) {
  const rows = new Map<string, StoredGuide>();
  const store: GuideStore = {
    find: async (_, id) => rows.get(id) ?? null,
    insert: async (row) => (rows.has(row.interviewId) ? false : (rows.set(row.interviewId, row), true)),
    statuses: async () => [],
    probes: async () => [],
  };
  const audit = vi.fn<GuidePorts['auditGuide']>(async () => {});
  const draftGuide = vi.fn(async () => draft);
  const ports: GuidePorts = {
    storeFor: () => ({ find: async () => interview }),
    guidesFor: () => store,
    draftGuide,
    auditGuide: audit,
    now: () => at,
  };
  return { ports, rows, audit, draftGuide, run: () => generateGuide(ports, {} as never, 'w1', 'i1') };
}

describe('generateGuide (AIV-P2-003)', () => {
  it('Scenario: guide is stored for the scheduled interview and audited from its gaps', async () => {
    const { rows, audit, draftGuide, run } = setup();
    await run();
    expect(draftGuide).toHaveBeenCalledWith({}, 'w1', {
      candidateId: 'daniel',
      jobId: 'job-sae',
      competencyIds: ['c-retrieval', 'c-cost', 'c-llm'],
    });
    expect(rows.get('i1')).toMatchObject({ status: 'ready', createdAt: at });
    expect(rows.get('i1')?.gaps.map((g) => g.competencyId)).toEqual(['c-retrieval', 'c-cost']);
    expect(audit).toHaveBeenCalledWith({}, 'w1', {
      interviewId: 'i1',
      round: 1,
      gaps: 2,
      note: 'Round 1 guide generated from 2 evidence gaps.',
    });
  });

  it('a duplicated message stores and audits the guide once, and asks the model once', async () => {
    const { audit, draftGuide, run } = setup();
    await run();
    await run();
    expect(draftGuide).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenCalledTimes(1);
  });

  it('Scenario: candidate with no gaps: stored no_gaps, not audited', async () => {
    const { rows, audit, run } = setup({ status: 'no_gaps' });
    await run();
    expect(rows.get('i1')).toMatchObject({ status: 'no_gaps', gaps: [] });
    expect(audit).not.toHaveBeenCalled();
  });

  it('a failed draft, or one off its shape, is stored "Guide could not be generated"', async () => {
    const failed = setup({ status: 'failed', reason: 'question_too_long' });
    await failed.run();
    expect(failed.rows.get('i1')?.status).toBe('failed');
    const odd = setup({ status: 'ready', promptVersion: 'x@1', gaps: [{ ...gap('c-cost'), extra: 'text' }] });
    await odd.run();
    expect(odd.rows.get('i1')).toMatchObject({ status: 'failed', gaps: [] });
    expect(odd.audit).not.toHaveBeenCalled();
  });

  it('an interview gone, completed or cancelled is left alone', async () => {
    for (const interview of [null, { ...INTERVIEW, status: 'completed' }, { ...INTERVIEW, status: 'cancelled' }]) {
      const { rows, draftGuide, run } = setup(READY, interview as Interview | null);
      await run();
      expect(rows.size).toBe(0);
      expect(draftGuide).not.toHaveBeenCalled();
    }
  });
});
