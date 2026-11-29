import type { WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { requestUseCases, type EvidenceRequestView, type RequestPorts } from './requests.ts';

// AIV-P1-038: what a draft's message is drafted from. The store, the audit and row-level security are proven against
// PostgreSQL in tests/integration/src/evidence-requests.test.ts. Synthetic cast only.
const ctx = { workspaceId: 'w1', userId: 'u1', tx: {} } as unknown as WorkspaceContext;
const draft: EvidenceRequestView = {
  id: 'r1',
  workspaceId: 'w1',
  candidateId: 'sara',
  jobId: 'job',
  requestedBy: 'u1',
  message: null,
  status: 'draft',
  followUpAfterDays: 2,
  followUpMaxCount: 2,
  sentAt: null,
  createdAt: new Date('2026-11-20T09:00:00.000Z'),
  items: [
    { competencyId: 'c-arabic', itemId: 'i-arabic', claim: 'States they built a Gulf Arabic evaluation set.' },
    { competencyId: 'c-cost', itemId: 'i-cost', claim: 'Cut the cost per request by 40%.' },
  ],
};

const useCases = (over: Partial<RequestPorts>) =>
  requestUseCases({
    authorize: async () => undefined,
    requestStoreFor: () => ({ get: async () => draft }) as never,
    mappingStoreFor: () => ({
      newest: async () =>
        ({
          changes: [
            { competencyId: 'c-cost', closes: { gapId: 'g1' }, text: 'A billing export from before and after.' },
            { competencyId: 'c-other', closes: { gapId: 'g2' }, text: 'Never sent: not on the request.' },
          ],
        }) as never,
    }),
    logDraftFailed: vi.fn(),
    ...over,
  } as RequestPorts);

describe('draftRequestMessage', () => {
  it("sends each item's claim, with what would show it for its own competency only", async () => {
    const draftAsks = vi.fn(async () => ({ phrases: ['a', 'b'], examples: ['a document', 'a write-up'] }));
    const result = await useCases({ draftAsks }).draftRequestMessage(ctx, 'r1');
    expect(draftAsks).toHaveBeenCalledWith(ctx, 'sara', [
      { itemId: 'i-arabic', text: 'States they built a Gulf Arabic evaluation set.' },
      {
        itemId: 'i-cost',
        text: 'Cut the cost per request by 40%.\nEvidence that would show it: A billing export from before and after.',
      },
    ]);
    expect(result.drafted).toEqual({ phrases: ['a', 'b'], examples: ['a document', 'a write-up'] });
  });

  // AIV-P1-172 "A claim that maps to two competencies is asked once".
  it('a claim on two competencies is one source, with what would show it for each', async () => {
    const twice = {
      ...draft,
      items: [
        { competencyId: 'c-cost', itemId: 'i-rag', claim: 'Built and run the retrieval-augmented support assistant.' },
        { competencyId: 'c-arabic', itemId: 'i-arabic', claim: 'States they built a Gulf Arabic evaluation set.' },
        { competencyId: 'c-rag', itemId: 'i-rag', claim: 'Built and run the retrieval-augmented support assistant.' },
      ],
    };
    const draftAsks = vi.fn(async () => ({ phrases: ['a', 'b'], examples: ['a document'] }));
    await useCases({ draftAsks, requestStoreFor: () => ({ get: async () => twice }) as never }).draftRequestMessage(
      ctx,
      'r1',
    );
    expect(draftAsks).toHaveBeenCalledWith(ctx, 'sara', [
      {
        itemId: 'i-rag',
        text: 'Built and run the retrieval-augmented support assistant.\nEvidence that would show it: A billing export from before and after.',
      },
      { itemId: 'i-arabic', text: 'States they built a Gulf Arabic evaluation set.' },
    ]);
  });

  // SAFETY: mutation check: rethrew the model's error in draftRequestMessage -> this test failed
  it('a failed call is the template, logged with the request id and the error name only', async () => {
    const logDraftFailed = vi.fn();
    const draftAsks = vi.fn(async () => Promise.reject(new SyntaxError('Cut the cost per request by 40%.')));
    const result = await useCases({ draftAsks, logDraftFailed }).draftRequestMessage(ctx, 'r1');
    expect(result.drafted).toBeNull();
    expect(logDraftFailed).toHaveBeenCalledWith('r1', 'SyntaxError');
  });

  it('a saved message, or an app with no AI, is drafted by nobody', async () => {
    const draftAsks = vi.fn();
    const saved = { ...draft, message: 'Hi Sara,' };
    const store = () => ({ get: async () => saved }) as never;
    expect((await useCases({ draftAsks, requestStoreFor: store }).draftRequestMessage(ctx, 'r1')).drafted).toBeNull();
    expect(draftAsks).not.toHaveBeenCalled();
    expect((await useCases({}).draftRequestMessage(ctx, 'r1')).drafted).toBeNull();
  });
});

describe('Only admins and recruiters reach a request (AGENTS.md 1.3)', () => {
  // SAFETY: mutation check: removed `await authorize(ctx, 'candidate.create')` from getOpenRequest, draftRequestMessage and saveRequestMessage in turn -> this test failed each time
  it('a refused member (a hiring owner, an interviewer) reads, drafts and saves nothing', async () => {
    const refused = new Error('Forbidden');
    const authorize = vi.fn(async () => Promise.reject(refused));
    const get = vi.fn(async () => draft);
    const getOpen = vi.fn(async () => draft);
    const setMessage = vi.fn(async () => true);
    const draftAsks = vi.fn();
    const cases = useCases({ authorize, draftAsks, requestStoreFor: () => ({ get, getOpen, setMessage }) as never });
    await expect(cases.getOpenRequest(ctx, 'sara', 'job')).rejects.toBe(refused);
    await expect(cases.draftRequestMessage(ctx, 'r1')).rejects.toBe(refused);
    await expect(cases.saveRequestMessage(ctx, 'r1', 'Hi Sara,')).rejects.toBe(refused);
    expect(authorize.mock.calls.map((call) => (call as unknown[])[1])).toEqual([
      'candidate.create',
      'candidate.create',
      'candidate.create',
    ]);
    for (const read of [get, getOpen, setMessage, draftAsks]) expect(read).not.toHaveBeenCalled();
  });
});

describe('sendRequests (AIV-P1-039)', () => {
  // SAFETY: mutation check: audited inside the loop in sendAll (after each request's writes) -> this test failed
  it('a bulk send writes every audit entry after every other write, the last statements before commit', async () => {
    const calls: string[] = [];
    const log =
      (name: string) =>
      async (...args: unknown[]) => {
        calls.push(`${name} ${String(args.find((a) => typeof a === 'string' && a.startsWith('r')) ?? '')}`.trim());
        return true;
      };
    const sent = await useCases({
      requestStoreFor: () =>
        ({
          get: async (_w: string, id: string) => ({ ...draft, id }),
          setStatus: log('status'),
          insertToken: log('token'),
        }) as never,
      publishRequestEvent: async (_tx, request) => void calls.push(`event ${request.id}`),
      audit: async (_c, entry) => void calls.push(`audit ${entry.subject.id}`),
      newToken: () => ({ token: `t${calls.length}`, hash: 'h' }),
      now: () => new Date('2026-11-20T09:00:00.000Z'),
    }).sendRequests(
      ctx,
      ['r1', 'r2'].map((requestId) => ({
        requestId,
        message: 'Hi,',
        followUp: true,
        queueEmail: async () => void calls.push(`email ${requestId}`),
      })),
    );
    expect(calls).toEqual([
      'status r1',
      'token r1',
      'event r1',
      'email r1',
      'status r2',
      'token r2',
      'event r2',
      'email r2',
      'audit r1',
      'audit r2',
    ]);
    expect(new Set(sent.map((s) => s.portalToken)).size).toBe(2);
  });
});
