import { EvidenceError } from '@credalent/evidence';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openEvidenceRequest, saveEvidenceRequestMessage, sendEvidenceRequests } from './evidenceRequest.ts';

// AIV-P1-038: "Request evidence" opens a draft and its message; nothing is sent. AIV-P1-039: only "Send request"
// sends. Drafting, sending once, the audit and row-level security are proven against PostgreSQL in
// tests/integration/src/evidence-requests.test.ts.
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
  getRequest: vi.fn(),
}));
const authorize = vi.hoisted(() => vi.fn());
const queueEmail = vi.hoisted(() => vi.fn());
const outbound = vi.hoisted(() => ({ on: true }));
vi.mock('@/server/evidence', () => ({ getEvidence: () => evidence }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
  // As the real one: the input parsed first, then the role checked, then the handler, in one transaction.
  workspaceAction:
    (
      action: string,
      handler: (c: object, input: unknown) => unknown,
      { input }: { input: { parse(v: unknown): unknown } },
    ) =>
    async (raw: unknown) => {
      const parsed = input.parse(raw);
      await authorize(ctx, action);
      return handler(ctx, parsed);
    },
}));
vi.mock('@/server/jobs', () => ({ getJobs: () => ({ getJob: async () => ({ title: 'Senior AI Engineer' }) }) }));
const person = vi.hoisted(() => ({ value: { emails: ['sara.al.qahtani@example.com'] } as { emails: string[] } }));
vi.mock('@/server/people', () => ({ getCandidates: () => ({ getPerson: async () => person.value }) }));
vi.mock('@/server/notifications', () => ({
  getNotifications: () => (outbound.on ? { notifications: { queueEmail }, origin: 'https://credalent.example' } : null),
  senderFor: async () => ({ name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo' }),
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
  outbound.on = true;
  person.value = { emails: ['sara.al.qahtani@example.com'] };
  evidence.getRequest.mockResolvedValue(draft);
  // The module's send: it calls back to queue the email with the token it issued.
  evidence.sendRequest.mockImplementation(async (_c, id: string, _send, queue: (s: object) => Promise<unknown>) => {
    await queue({ request: { ...draft, id }, portalToken: 'tok_9fK2xQ' });
  });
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

describe('sendEvidenceRequests', () => {
  const OTHER = '0190d4a2-0000-7000-8000-0000000000d2';
  const message = 'Hi Sara, could you share the cost dashboard?';
  const input = (over: object = {}) => ({ requests: [{ requestId: REQUEST, message }], followUp: true, ...over });

  it('Scenario: Send one request: sent with the message as shown, the email queued with its portal link only', async () => {
    expect(await sendEvidenceRequests(input({ followUp: false }))).toEqual({ status: 'sent', count: 1 });
    expect(authorize).toHaveBeenCalledWith(ctx, 'candidate.create');
    expect(evidence.sendRequest).toHaveBeenCalledWith(ctx, REQUEST, { message, followUp: false }, expect.any(Function));
    expect(queueEmail).toHaveBeenCalledOnce();
    const [, email] = queueEmail.mock.calls[0] ?? [];
    expect(email).toMatchObject({
      template: 'evidence-request',
      to: 'sara.al.qahtani@example.com',
      causedBy: REQUEST,
      data: { jobTitle: 'Senior AI Engineer', message, link: 'https://credalent.example/r/tok_9fK2xQ' },
    });
  });

  it('Scenario: Send in bulk: each request sent with its own message, its own email', async () => {
    const requests = [REQUEST, OTHER].map((requestId) => ({ requestId, message: `${message} ${requestId}` }));
    expect(await sendEvidenceRequests(input({ requests }))).toEqual({ status: 'sent', count: 2 });
    expect(queueEmail.mock.calls.map(([, e]) => [e.causedBy, e.data.message])).toEqual(
      requests.map((r) => [r.requestId, r.message]),
    );
  });

  // SAFETY: mutation check: removed the sendsTemplateUnedited refusal in sendEvidenceRequests -> this test failed
  it('the unedited template is never sent, even with its greeting changed', async () => {
    const template =
      'Hi there,\n\nTo complete your assessment for Senior AI Engineer, could you share anything that shows the work behind this point?\n(1) “Cut the cost per request by 40%.”\n\nThanks.';
    expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: template }] }))).toEqual({
      status: 'unedited',
    });
    expect(evidence.sendRequest).not.toHaveBeenCalled();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('Scenario: Double click sends once: a request sent already is not sent again', async () => {
    evidence.getRequest.mockResolvedValue({ ...draft, status: 'sent' });
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'alreadySent' });
    // Two racing sends: the module's compare-and-set refuses the second.
    evidence.getRequest.mockResolvedValue(draft);
    evidence.sendRequest.mockRejectedValueOnce(new EvidenceError('request_status'));
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'alreadySent' });
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('no email on file, or sending off, sends nothing', async () => {
    person.value = { emails: [] };
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'noEmail' });
    person.value = { emails: ['sara.al.qahtani@example.com'] };
    outbound.on = false;
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'failed' });
    expect(evidence.sendRequest).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: changed the policy to workspaceAction('candidate.view', …) and let view pass -> this test failed
  it('Scenario: Not allowed: an interviewer gets the 403 page and nothing is queued', async () => {
    authorize.mockImplementation(async (_c, action: string) => {
      if (action === 'candidate.create') throw new ForbiddenError();
    });
    await expect(sendEvidenceRequests(input())).rejects.toThrow('403');
    expect(evidence.sendRequest).not.toHaveBeenCalled();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('a malformed input sends nothing', async () => {
    expect(await sendEvidenceRequests(input({ requests: [] }))).toEqual({ status: 'failed' });
    expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: ' ' }] }))).toEqual({
      status: 'failed',
    });
    expect(evidence.sendRequest).not.toHaveBeenCalled();
  });
});
