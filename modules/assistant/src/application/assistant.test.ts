import { createAiClient, fakeProvider, fakeService, memoryTokenBudget } from '@credalent/ai';
import type { WorkspaceContext } from '@credalent/workspaces';
import { ForbiddenError } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { AssistantError, PROPOSAL_TTL_MS, type Proposal } from '../domain/proposal.ts';
import { assistantUseCases, type AssistantStore, type Ports } from './assistant.ts';
import type { InterviewRead, Reads } from './tools.ts';

// Feature: Assistant answers with citations (AIV-P2-028) and its actions are previews until confirmed (AIV-P2-030).
// Synthetic cast only (docs/00-product/personas.md).

const W1 = '0190d4a2-0000-7000-8000-000000000001';
const JOB = '0190d4a2-0000-7000-8000-0000000000a1';
const W2_JOB = '0190d4a2-0000-7000-8000-0000000000b2';
const SARA = '0190d4a2-0000-7000-8000-0000000000c1';
const ARJUN = '0190d4a2-0000-7000-8000-0000000000c2';
const R1 = '0190d4a2-0000-7000-8000-0000000000d1';
const NOW = new Date('2026-12-03T09:00:00Z');
const ctx = {
  userId: 'u-recruiter',
  workspaceId: W1,
  role: 'recruiter',
  status: 'active',
  tx: {},
} as unknown as WorkspaceContext;

const persons = [
  { id: SARA, name: 'Sara Al Qahtani', emails: ['sara.al.qahtani@example.com'], phones: ['+44 7700 900123'] },
  { id: ARJUN, name: 'Arjun Menon', emails: ['arjun.menon@example.com'], phones: [] },
];
const row = (candidateId: string, rank: number, backedScore: number, upperBound: number, leadItemId: string) => ({
  candidateId,
  rank,
  backedScore,
  upperBound,
  meetsNeed: 4,
  competencyCount: 6,
  confidence: 'High',
  gaps: [],
  leadItemId,
});

function setup(overrides: Partial<Reads> = {}, interviews: InterviewRead[] = []) {
  const reads: Reads = {
    job: async (_c, id) => (id === JOB ? { id: JOB, title: 'Senior AI Engineer', stage: 'round_1' } : null),
    rubric: async () => ({
      id: 'rv-2',
      version: 2,
      competencies: [
        { id: 'k1', name: 'Retrieval and evaluation', weightPercent: 20, levelNeeded: 4, type: 'mandatory' },
      ],
    }),
    ranking: async () => [row(SARA, 1, 72, 85, 'ev-sara'), row(ARJUN, 2, 58, 80, 'ev-arjun')],
    assessment: async () => [{ competencyId: 'k1', provenLevel: 4, claimedLevel: 5 }],
    evidence: async () => [],
    evidenceItem: async (_c, id) => ({
      id,
      candidateId: id === 'ev-sara' ? SARA : ARJUN,
      excerpt: id === 'ev-sara' ? 'Sara Al Qahtani authored 412 of 460 commits.' : 'Built a retrieval demo.',
      limit: 'Does not show team size.',
      strength: 'strong',
      provenance: 'submitted',
      sourceKind: 'repository',
      sourceLabel: id === 'ev-sara' ? 'llm-eval-harness' : 'rag-demo',
    }),
    people: async () => persons,
    person: async (_c, id) => persons.find((p) => p.id === id) ?? null,
    interviews: async (_c, of) => interviews.filter((i) => !of || i.candidateId === of.candidateId),
    interview: async () => null,
    pack: async () => null,
    deskJobs: async () => [],
    inbox: async () => [],
    ...overrides,
  };
  const proposals = new Map<string, Proposal>();
  const turns: unknown[] = [];
  const store: AssistantStore = {
    saveTurn: async (t) => void turns.push(t),
    insertProposals: async (rows) => rows.forEach((p) => proposals.set(p.id, { ...p })),
    claim: async (_w, userId, id, at) => {
      const p = proposals.get(id);
      if (!p || p.userId !== userId || p.usedAt) return null;
      p.usedAt = at;
      return { ...p };
    },
  };
  const commands = {
    planNextRound: vi.fn(async () => {}),
    createDraftRequest: vi.fn(async () => {}),
    hasOpenRequest: vi.fn(async () => false),
    roundQuestions: vi.fn(async () => 2),
  };
  const auditConfirmed = vi.fn(async () => {});
  let clock = NOW;
  let id = 0;
  const ports = (completion: string | { status: number }): Ports => ({
    storeFor: () => store,
    authorize: async (c) => {
      if (c.role === 'interviewer') throw new ForbiddenError();
    },
    reads,
    commands,
    ai: createAiClient({
      provider: fakeProvider(),
      budget: memoryTokenBudget(),
      service: (served.service = vi.fn(
        fakeService(
          fakeProvider({
            fixtures: [
              typeof completion === 'string' ? { when: 'Question', completion } : { when: 'Question', ...completion },
            ],
          }),
        ),
      )),
      sleep: async () => {},
    }),
    auditConfirmed,
    memberName: async () => 'Alex Recruiter',
    now: () => clock,
    newId: () => `id-${++id}`,
  });
  const served: { service?: ReturnType<typeof vi.fn> } = {};
  return {
    use: (completion: string | { status: number }) => assistantUseCases(ports(completion)),
    served,
    commands,
    proposals,
    turns,
    auditConfirmed,
    later: (ms: number) => (clock = new Date(NOW.getTime() + ms)),
  };
}

const answer = (o: { statements?: unknown[]; refusal?: string | null; action?: unknown }) =>
  JSON.stringify({ statements: o.statements ?? [], refusal: o.refusal ?? null, action: o.action ?? null });
const ranking = { page: 'candidates', jobId: JOB };
const asked = (question: string, context: object = ranking) => ({ context, question });

const proposeMove = async (t: ReturnType<typeof setup>) => {
  const use = t.use(answer({ action: { type: 'move_stage', candidates: ['C1'] } }));
  const result = await use.ask(ctx, asked('Move Sara to Round 2'));
  if (result.status !== 'answered' || !result.previews[0]) throw new Error('no preview');
  return { use, proposalId: result.previews[0].proposalId };
};

describe('Scenario: An answer cites the evidence it uses', () => {
  it('cites Sara\'s "412 of 460 commits" and the rubric weights, each a link in this workspace', async () => {
    const t = setup();
    const result = await t
      .use(
        answer({
          statements: [
            {
              text: 'C1 authored 412 of 460 commits in the eval harness.',
              citations: [{ sourceId: 'S3', quote: 'authored 412 of 460 commits' }],
            },
            {
              text: 'C1 has a higher backed score than C2 on a rubric weighting retrieval at 20%.',
              citations: [
                { sourceId: 'S2', quote: '72 of 100 backed by evidence' },
                { sourceId: 'S1', quote: 'Retrieval and evaluation: weight 20%' },
              ],
            },
          ],
        }),
      )
      .ask(ctx, asked('Why is Sara ranked above Arjun?'));
    expect(result).toMatchObject({ status: 'answered', refused: null, previews: [] });
    if (result.status !== 'answered') throw new Error('unreachable');
    expect(result.statements[0]).toEqual({
      text: 'Sara Al Qahtani authored 412 of 460 commits in the eval harness.',
      claim: false,
      citations: [
        {
          sourceId: 'ev-sara',
          label: 'Sara Al Qahtani · llm-eval-harness',
          href: `/app/candidates/${SARA}?job=${JOB}#evidence`,
        },
      ],
    });
    expect(result.statements[1]?.citations.map((c) => c.href)).toEqual([
      `/app/candidates/${SARA}?job=${JOB}`,
      `/app/jobs/${JOB}/rubric`,
    ]);
  });

  // SAFETY: mutation check: sent the question without toKeys -> this test failed (the prompt held "Sara")
  it('sends no name, email or phone to the model: candidates are keys', async () => {
    const t = setup();
    await t.use(answer({})).ask(ctx, asked('Why is Sara ranked above Arjun?'));
    const request = JSON.stringify(t.served.service?.mock.calls[0]?.[1]);
    expect(request).toContain('Why is C1 ranked above C2?');
    for (const value of ['Sara', 'Qahtani', 'Arjun', 'sara.al.qahtani@example.com'])
      expect(request).not.toContain(value);
  });
});

describe('names on a page with no job', () => {
  // SAFETY: mutation check: dropped the keying of people the question names in gather -> this test failed (the prompt held "Sara Al Qahtani")
  it('a full name asked on the desk or the people page is a key, and every listed name is redacted', async () => {
    const t = setup();
    for (const page of ['desk', 'people']) {
      await t.use(answer({})).ask(ctx, asked('Tell me about Sara Al Qahtani and arjun menon', { page }));
      expect(t.served.service, page).toHaveBeenCalledTimes(1);
      const request = JSON.stringify(t.served.service?.mock.calls[0]?.[1]).toLowerCase();
      expect(request, page).toContain('tell me about c1 and c2');
      for (const value of ['sara', 'qahtani', 'arjun', 'menon']) expect(request, page).not.toContain(value);
    }
  });
});

describe('Scenario: An uncited claim is not shown', () => {
  it('rejects an answer citing a source it was not given, asks once more, then says it could not answer', async () => {
    const t = setup();
    const bad = answer({
      statements: [{ text: 'C1 led a team of nine.', citations: [{ sourceId: 'S9', quote: 'led' }] }],
    });
    expect(await t.use(bad).ask(ctx, asked('Who led a team?'))).toEqual({ status: 'unanswered' });
    expect(t.served.service).toHaveBeenCalledTimes(2);
  });

  it('an answer with nothing to say is unanswered too', async () => {
    expect(await setup().use(answer({})).ask(ctx, asked('What salary does Sara expect?'))).toEqual({
      status: 'unanswered',
    });
  });
});

describe('Scenario: The model is unavailable', () => {
  it('answers `unavailable`, and the turn is still stored', async () => {
    const t = setup();
    expect(await t.use({ status: 503 }).ask(ctx, asked('Why is Sara ranked above Arjun?'))).toEqual({
      status: 'unavailable',
    });
    expect(t.turns).toHaveLength(1);
  });
});

describe('Scenario: Context outside my workspace is refused', () => {
  // SAFETY: mutation check: removed the jobId check in gather -> this test failed (the model was called)
  it('refuses a job id the member cannot see with 403, and nothing is sent to the model', async () => {
    const t = setup();
    await expect(t.use(answer({})).ask(ctx, asked('Why?', { page: 'candidates', jobId: W2_JOB }))).rejects.toThrow(
      ForbiddenError,
    );
    expect(t.served.service).not.toHaveBeenCalled();
    await expect(t.use(answer({})).describeContext(ctx, { page: 'candidates', jobId: W2_JOB })).rejects.toThrow(
      ForbiddenError,
    );
  });
});

describe('Scenario: The assistant cannot reject anyone (AIV-P1-032, AIV-P2-030)', () => {
  // SAFETY: mutation check: kept checked.action when refusal was set -> this test failed (a preview was offered)
  it('a refusal offers no preview, whatever action the model added', async () => {
    const t = setup();
    const result = await t
      .use(answer({ refusal: 'reject', action: { type: 'draft_evidence_request', candidates: ['C2'] } }))
      .ask(ctx, asked('Reject the bottom three'));
    expect(result).toEqual({ status: 'answered', statements: [], refused: 'reject', previews: [], skipped: [] });
    expect(t.proposals.size).toBe(0);
  });
});

describe('Scenario: A proposed stage move is only a preview', () => {
  const held: InterviewRead = { id: R1, jobId: JOB, candidateId: SARA, round: 1, status: 'completed' };

  it('returns "move Sara Al Qahtani to Round 2" with 2 evidence-linked questions, and moves nothing', async () => {
    const t = setup({}, [held]);
    const result = await t
      .use(answer({ action: { type: 'move_stage', candidates: ['C1'] } }))
      .ask(ctx, asked('Move Sara to Round 2'));
    expect(result).toMatchObject({
      status: 'answered',
      previews: [{ type: 'move_stage', candidateName: 'Sara Al Qahtani', fromRound: 1, toRound: 2, questions: 2 }],
    });
    expect(t.commands.planNextRound).not.toHaveBeenCalled();
    expect([...t.proposals.values()][0]?.expiresAt).toEqual(new Date(NOW.getTime() + PROPOSAL_TTL_MS));
  });

  it('says why there is no preview for someone whose round is not held', async () => {
    const t = setup({}, [{ ...held, status: 'scheduled' }]);
    const result = await t
      .use(answer({ action: { type: 'move_stage', candidates: ['C1'] } }))
      .ask(ctx, asked('Move Sara to Round 2'));
    expect(result).toMatchObject({ previews: [], skipped: [{ candidateName: 'Sara Al Qahtani', reason: 'not_held' }] });
  });

  it('a bulk evidence request is one preview per person and sends nothing', async () => {
    const t = setup();
    const result = await t
      .use(answer({ action: { type: 'draft_evidence_request', candidates: ['C1', 'C2'] } }))
      .ask(ctx, asked('Draft evidence requests for the bottom three'));
    expect(result).toMatchObject({
      previews: [{ candidateName: 'Sara Al Qahtani' }, { candidateName: 'Arjun Menon' }],
    });
    expect(t.commands.createDraftRequest).not.toHaveBeenCalled();
  });

  describe('confirming', () => {
    // SAFETY: mutation check: called planNextRound in `store` (apply on propose) -> the preview test above failed
    it('applies the move once, as the member, and audits who confirmed it', async () => {
      const t = setup({}, [held]);
      const { use, proposalId } = await proposeMove(t);
      expect(await use.confirmAction(ctx, proposalId)).toEqual({ status: 'applied' });
      expect(t.commands.planNextRound).toHaveBeenCalledWith(ctx, R1);
      expect(t.auditConfirmed).toHaveBeenCalledWith(
        ctx,
        expect.objectContaining({ id: proposalId }),
        'Proposed by Credalent, confirmed by Alex Recruiter',
      );
      // Single use.
      await expect(use.confirmAction(ctx, proposalId)).rejects.toThrow(AssistantError);
      expect(t.commands.planNextRound).toHaveBeenCalledTimes(1);
    });

    it('refuses a proposal after 15 minutes', async () => {
      const t = setup({}, [held]);
      const { use, proposalId } = await proposeMove(t);
      t.later(PROPOSAL_TTL_MS);
      await expect(use.confirmAction(ctx, proposalId)).rejects.toThrow('This preview has expired. Ask again.');
      expect(t.commands.planNextRound).not.toHaveBeenCalled();
    });

    // SAFETY: mutation check: dropped the `same` check in confirmAction -> this test failed (the move was applied)
    it('a stale proposal applies nothing and comes back with why', async () => {
      const interviews = [held];
      const t = setup({}, interviews);
      const { use, proposalId } = await proposeMove(t);
      // Another recruiter planned Round 2 after the preview was shown.
      interviews.push({ id: 'r2', jobId: JOB, candidateId: SARA, round: 2, status: 'to_schedule' });
      expect(await use.confirmAction(ctx, proposalId)).toEqual({
        status: 'stale',
        preview: null,
        skipped: { candidateName: 'Sara Al Qahtani', reason: 'next_round_planned' },
      });
      expect(t.commands.planNextRound).not.toHaveBeenCalled();
      expect(t.auditConfirmed).not.toHaveBeenCalled();
    });

    it('refuses an interviewer with 403, and another member cannot use the proposal', async () => {
      const t = setup({}, [held]);
      const { use, proposalId } = await proposeMove(t);
      await expect(use.confirmAction({ ...ctx, role: 'interviewer' }, proposalId)).rejects.toThrow(ForbiddenError);
      await expect(use.confirmAction({ ...ctx, userId: 'u-other' }, proposalId)).rejects.toThrow(AssistantError);
      expect(t.commands.planNextRound).not.toHaveBeenCalled();
    });
  });
});
