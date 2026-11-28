import { EvidenceError } from '@credalent/evidence';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openEvidenceRequest, saveEvidenceRequestMessage } from './evidenceRequest.ts';

// AIV-P1-038: "Request evidence" opens a draft and its message; nothing is sent. Drafting, the audit and row-level
// security are proven against PostgreSQL in tests/integration/src/evidence-requests.test.ts.
const CANDIDATE = '0190d4a2-0000-7000-8000-0000000000a1';
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const REQUEST = '0190d4a2-0000-7000-8000-0000000000d1';
const ctx = {};
const items = [{ competencyId: 'c1', itemId: 'i1', claim: 'Cut the cost per request by 40%.' }];
const draft = { id: REQUEST, status: 'draft', message: null, items };
const evidence = vi.hoisted(() => ({
  getOpenRequest: vi.fn(),
  createDraftRequest: vi.fn(),
  draftRequestMessage: vi.fn(),
  saveRequestMessage: vi.fn(),
  sendRequest: vi.fn(),
}));
vi.mock('@/server/evidence', () => ({ getEvidence: () => evidence }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
}));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && error.message.startsWith('NEXT_')) throw error;
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  evidence.draftRequestMessage.mockResolvedValue({ request: draft, drafted: null });
});

describe('openEvidenceRequest', () => {
  // SAFETY: mutation check: called evidence.sendRequest after drafting in openEvidenceRequest -> this test failed
  it('creates a draft when none is open, and drafts its message without sending it', async () => {
    evidence.getOpenRequest.mockResolvedValue(null);
    evidence.createDraftRequest.mockResolvedValue(draft);
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({
      status: 'ready',
      draft: { requestId: REQUEST, saved: null, claims: ['Cut the cost per request by 40%.'], drafted: null },
    });
    expect(evidence.createDraftRequest).toHaveBeenCalledWith(ctx, { candidateId: CANDIDATE, jobId: JOB });
    expect(evidence.sendRequest).not.toHaveBeenCalled();
  });

  it('reuses the open draft, and says so when the open request was sent already', async () => {
    evidence.getOpenRequest.mockResolvedValue(draft);
    expect((await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).status).toBe('ready');
    expect(evidence.createDraftRequest).not.toHaveBeenCalled();
    evidence.getOpenRequest.mockResolvedValue({ ...draft, status: 'sent' });
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({ status: 'alreadySent' });
  });

  it('nothing resting on a claim is "nothing"; a refusal is the 403 page; a malformed id is not found', async () => {
    evidence.getOpenRequest.mockResolvedValue(null);
    evidence.createDraftRequest.mockRejectedValue(new EvidenceError('nothing_to_request'));
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({ status: 'nothing' });
    evidence.getOpenRequest.mockRejectedValue(new ForbiddenError());
    await expect(openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).rejects.toThrow('403');
    await expect(openEvidenceRequest({ candidateId: 'x', jobId: JOB })).rejects.toThrow('404');
  });
});

describe('saveEvidenceRequestMessage', () => {
  it('saves a non-empty message on the draft; an empty one is refused before the module', async () => {
    expect(await saveEvidenceRequestMessage({ requestId: REQUEST, message: 'Hi Sara,' })).toEqual({ ok: true });
    expect(evidence.saveRequestMessage).toHaveBeenCalledWith(ctx, REQUEST, 'Hi Sara,');
    expect(await saveEvidenceRequestMessage({ requestId: REQUEST, message: '  ' })).toEqual({ ok: false });
    evidence.saveRequestMessage.mockRejectedValueOnce(new EvidenceError('request_status'));
    expect(await saveEvidenceRequestMessage({ requestId: REQUEST, message: 'Later.' })).toEqual({ ok: false });
  });
});
