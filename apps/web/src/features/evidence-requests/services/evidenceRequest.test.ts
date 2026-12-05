import { EvidenceError } from '@credalent/evidence';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  openEvidenceRequest,
  reissueEvidenceRequestLink,
  resendEvidenceRequest,
  saveEvidenceRequestMessage,
  sendEvidenceRequests,
} from './evidenceRequest.ts';

// AIV-P1-038: "Request evidence" opens a draft and its message; nothing is sent. AIV-P1-039: only "Send request"
// sends. Drafting, sending once, the audit and row-level security are proven against PostgreSQL in
// tests/integration/src/evidence-requests.test.ts.
const CANDIDATE = '0190d4a2-0000-7000-8000-0000000000a1';
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const REQUEST = '0190d4a2-0000-7000-8000-0000000000d1';
const ctx = {};
const items = [{ competencyId: 'c1', itemId: 'i1', claim: 'Cut the cost per request by 40%.' }];
const draft = { id: REQUEST, status: 'draft', message: null, items, listedProfile: null };
const evidence = vi.hoisted(() => ({
  getOpenRequest: vi.fn(),
  createDraftRequest: vi.fn(),
  draftRequestMessage: vi.fn(),
  saveRequestMessage: vi.fn(),
  sendRequests: vi.fn(),
  reissuePortalLink: vi.fn(),
  resendRequest: vi.fn(),
  getRequest: vi.fn(),
}));
const authorize = vi.hoisted(() => vi.fn());
const queueEmail = vi.hoisted(() => vi.fn());
const outbound = vi.hoisted(() => ({ on: true }));
vi.mock('@/server/evidence', () => ({ getEvidence: () => evidence }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
  workspaceSteps: () => (fn: (c: object) => unknown) => fn(ctx),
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
  getNotifications: () =>
    outbound.on
      ? {
          notifications: {
            queueEmail,
            deleteUrl: (w: string, c: string) => `https://credalent.example/l/delete/${w}.${c}`,
          },
          origin: 'https://credalent.example',
        }
      : null,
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
  evidence.getRequest.mockImplementation(async (_c, id: string) => ({ ...draft, id }));
  // The module's send: it calls back to queue each email with the token it issued for that request.
  evidence.sendRequests.mockImplementation(
    async (_c, sends: { requestId: string; queueEmail?: (s: object) => Promise<unknown> }[]) => {
      const sent = sends.map(({ requestId: id }) => ({ request: { ...draft, id }, portalToken: `tok_${id}` }));
      for (const [i, { queueEmail: queue }] of sends.entries()) await queue?.(sent[i] ?? {});
      return sent;
    },
  );
  evidence.draftRequestMessage.mockResolvedValue({ request: draft, drafted: null });
});

describe('openEvidenceRequest', () => {
  // SAFETY: mutation check: called evidence.sendRequests after drafting in openEvidenceRequest -> this test failed
  it('creates a draft when none is open, and drafts its message without sending it', async () => {
    evidence.getOpenRequest.mockResolvedValue(null);
    evidence.createDraftRequest.mockResolvedValue(draft);
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({
      status: 'ready',
      draft: {
        requestId: REQUEST,
        saved: null,
        claims: ['Cut the cost per request by 40%.'],
        drafted: null,
        listedProfile: false,
        confirmLogin: false,
        noEmail: false,
      },
    });
    expect(evidence.createDraftRequest).toHaveBeenCalledWith(ctx, { candidateId: CANDIDATE, jobId: JOB });
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  it('AIV-P1-286: a candidate with no email on file opens a preview that offers the copied link', async () => {
    person.value = { emails: [] };
    evidence.getOpenRequest.mockResolvedValue(null);
    evidence.createDraftRequest.mockResolvedValue(draft);
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toMatchObject({
      status: 'ready',
      draft: { noEmail: true },
    });
  });

  it('Scenario: The listed profile alone can be requested (AIV-P1-210): a draft with only that item, nothing sent', async () => {
    const listed = {
      ...draft,
      items: [],
      listedProfile: { expansionId: 'x1', login: 'maria-santos-credalent-example' },
    };
    evidence.getOpenRequest.mockResolvedValue(listed);
    evidence.draftRequestMessage.mockResolvedValue({ request: listed, drafted: null });
    const opened = await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB });
    expect(opened).toMatchObject({ status: 'ready', draft: { claims: [], listedProfile: true } });
    // The login stays on the profile and the upload page: the preview learns only that the item is there.
    expect(JSON.stringify(opened)).not.toContain('maria-santos');
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  it('reuses the open draft, and says so when the open request was sent already', async () => {
    evidence.getOpenRequest.mockResolvedValue(draft);
    expect((await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).status).toBe('ready');
    expect(evidence.createDraftRequest).not.toHaveBeenCalled();
    evidence.getOpenRequest.mockResolvedValue({ ...draft, status: 'sent' });
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({ status: 'alreadySent' });
    // AIV-P1-204: a copied link still waiting can be replaced; once answered it is sent like any other.
    evidence.getOpenRequest.mockResolvedValue({ ...draft, status: 'opened', sentChannel: 'link' });
    expect(await openEvidenceRequest({ candidateId: CANDIDATE, jobId: JOB })).toEqual({
      status: 'linkSent',
      requestId: REQUEST,
    });
    evidence.getOpenRequest.mockResolvedValue({ ...draft, status: 'answered', sentChannel: 'link' });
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
    expect(evidence.sendRequests).toHaveBeenCalledWith(ctx, [
      {
        requestId: REQUEST,
        message,
        followUp: false,
        withoutListedProfile: false,
        channel: 'email',
        queueEmail: expect.any(Function),
      },
    ]);
    expect(queueEmail).toHaveBeenCalledOnce();
    const [, email] = queueEmail.mock.calls[0] ?? [];
    expect(email).toMatchObject({
      template: 'evidence-request',
      to: 'sara.al.qahtani@example.com',
      causedBy: REQUEST,
      data: {
        jobTitle: 'Senior AI Engineer',
        message,
        link: `https://credalent.example/r/tok_${REQUEST}`,
        deleteUrl: expect.stringMatching(/^https:\/\/credalent\.example\/l\/delete\//),
      },
    });
  });

  it('Scenario: Send in bulk: each request sent in one module call, with its own message, email and link', async () => {
    const requests = [REQUEST, OTHER].map((requestId) => ({ requestId, message: `${message} ${requestId}` }));
    expect(await sendEvidenceRequests(input({ requests }))).toEqual({ status: 'sent', count: 2 });
    // One call, so the module writes every audit entry after every request's writes (AGENTS.md 3.6).
    expect(evidence.sendRequests).toHaveBeenCalledOnce();
    expect(queueEmail.mock.calls.map(([, e]) => [e.causedBy, e.data.message, e.data.link])).toEqual(
      requests.map((r) => [r.requestId, r.message, `https://credalent.example/r/tok_${r.requestId}`]),
    );
  });

  // SAFETY: mutation check: removed the sendsTemplateUnedited refusal in sendEvidenceRequests -> this test failed
  it('the unedited template is never sent, even with its greeting changed', async () => {
    const template =
      'Hi there,\n\nTo complete your assessment for Senior AI Engineer, could you share anything that shows the work behind this point?\n(1) “Cut the cost per request by 40%.”\n\nThanks.';
    expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: template }] }))).toEqual({
      status: 'unedited',
    });
    expect(evidence.sendRequests).not.toHaveBeenCalled();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('Scenario: The listed profile left out (AIV-P1-210): the module is told to remove it before the send', async () => {
    const requests = [{ requestId: REQUEST, message, withoutListedProfile: true }];
    expect(await sendEvidenceRequests(input({ requests }))).toEqual({ status: 'sent', count: 1 });
    expect(evidence.sendRequests).toHaveBeenCalledWith(ctx, [
      expect.objectContaining({ requestId: REQUEST, withoutListedProfile: true }),
    ]);
  });

  it('a request for the listed profile only quotes no claim, so its message needs no rewrite', async () => {
    evidence.getRequest.mockResolvedValue({ ...draft, items: [] });
    const template =
      'Hi Maria,\n\nYour CV lists a GitHub profile we could not open. To complete your assessment for Senior AI Engineer, could you share a link to a public repository of your own work?';
    expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: template }] }))).toEqual({
      status: 'sent',
      count: 1,
    });
  });

  it('Scenario: Double click sends once: a request sent already is not sent again', async () => {
    evidence.getRequest.mockResolvedValueOnce({ ...draft, status: 'sent' });
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'alreadySent' });
    // Two racing sends: the module's compare-and-set refuses the second.
    evidence.sendRequests.mockRejectedValueOnce(new EvidenceError('request_status'));
    expect(await sendEvidenceRequests(input())).toEqual({ status: 'alreadySent' });
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('Scenario: A copied link says why: one request to a candidate with no email goes by link, nothing queued (AIV-P1-286)', async () => {
    person.value = { emails: [] };
    expect(await sendEvidenceRequests(input())).toEqual({
      status: 'linked',
      path: `/r/tok_${REQUEST}`,
      message,
      reason: 'noEmail',
    });
    // A link is never followed up by Credalent: the module schedules reminders for emailed requests only.
    expect(evidence.sendRequests).toHaveBeenCalledWith(ctx, [
      { requestId: REQUEST, message, followUp: true, withoutListedProfile: false, channel: 'link' },
    ]);
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('a bulk send with a candidate who has no email sends nothing; with sending off, a bulk send is refused', async () => {
    person.value = { emails: [] };
    const requests = [REQUEST, OTHER].map((requestId) => ({ requestId, message }));
    expect(await sendEvidenceRequests(input({ requests }))).toEqual({ status: 'noEmail' });
    expect(evidence.sendRequests).not.toHaveBeenCalled();
    outbound.on = false;
    expect(await sendEvidenceRequests(input({ requests }))).toEqual({ status: 'failed' });
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  describe('with sending off (AIV-P1-204)', () => {
    beforeEach(() => {
      outbound.on = false;
    });

    it('Scenario: Confirming creates the request and shows the link once: sent by link, nothing queued', async () => {
      // No email is needed: the person sends it themselves.
      person.value = { emails: [] };
      expect(await sendEvidenceRequests(input())).toEqual({
        status: 'linked',
        path: `/r/tok_${REQUEST}`,
        message,
        reason: 'off',
      });
      expect(evidence.sendRequests).toHaveBeenCalledWith(ctx, [
        { requestId: REQUEST, message, followUp: true, withoutListedProfile: false, channel: 'link' },
      ]);
      expect(queueEmail).not.toHaveBeenCalled();
    });

    // SAFETY: mutation check: moved the sendsTemplateUnedited refusal below the link path's push -> this test failed
    it('the unedited template is refused on the link path too', async () => {
      const template =
        'Hi,\n\nTo complete your assessment for Senior AI Engineer, could you share anything that shows the work behind this point?\n(1) “Cut the cost per request by 40%.”';
      expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: template }] }))).toEqual({
        status: 'unedited',
      });
      expect(evidence.sendRequests).not.toHaveBeenCalled();
    });

    // SAFETY: mutation check: changed the policy to workspaceAction('candidate.view', …) and let view pass -> this test failed
    it('a hiring owner or an interviewer gets the 403 page and no link exists', async () => {
      authorize.mockRejectedValueOnce(new ForbiddenError());
      await expect(sendEvidenceRequests(input())).rejects.toThrow('403');
      expect(evidence.sendRequests).not.toHaveBeenCalled();
    });
  });

  // SAFETY: mutation check: changed the policy to workspaceAction('candidate.view', …) and let view pass -> this test failed
  it('Scenario: Not allowed: an interviewer gets the 403 page and nothing is queued', async () => {
    authorize.mockImplementation(async (_c, action: string) => {
      if (action === 'candidate.create') throw new ForbiddenError();
    });
    await expect(sendEvidenceRequests(input())).rejects.toThrow('403');
    expect(evidence.sendRequests).not.toHaveBeenCalled();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('a malformed input sends nothing', async () => {
    expect(await sendEvidenceRequests(input({ requests: [] }))).toEqual({ status: 'failed' });
    expect(await sendEvidenceRequests(input({ requests: [{ requestId: REQUEST, message: ' ' }] }))).toEqual({
      status: 'failed',
    });
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });
});

describe('reissueEvidenceRequestLink (AIV-P1-204)', () => {
  // The send's 403 test leaves its refusal in place.
  beforeEach(() => authorize.mockReset());

  // SAFETY: mutation check: changed the reissue policy to workspaceAction('candidate.view', …) -> this test failed
  it('Scenario: A lost link is replaced: the new link and the sent message, once', async () => {
    evidence.reissuePortalLink.mockResolvedValue({
      request: { ...draft, message: 'Hi Sara,' },
      portalToken: 'tok_new',
    });
    expect(await reissueEvidenceRequestLink({ requestId: REQUEST })).toEqual({
      status: 'linked',
      path: '/r/tok_new',
      message: 'Hi Sara,',
    });
    expect(authorize).toHaveBeenCalledWith(ctx, 'candidate.create');
    expect(evidence.reissuePortalLink).toHaveBeenCalledWith(ctx, REQUEST);
  });

  it('a hiring owner or an interviewer gets the 403 page and no new link', async () => {
    authorize.mockRejectedValueOnce(new ForbiddenError());
    await expect(reissueEvidenceRequestLink({ requestId: REQUEST })).rejects.toThrow('403');
    expect(evidence.reissuePortalLink).not.toHaveBeenCalled();
  });

  it("another workspace's request, a racing second press or a malformed id changes nothing", async () => {
    evidence.reissuePortalLink.mockRejectedValueOnce(new EvidenceError('request_not_found'));
    expect(await reissueEvidenceRequestLink({ requestId: REQUEST })).toEqual({ status: 'failed' });
    evidence.reissuePortalLink.mockRejectedValueOnce(new EvidenceError('request_status'));
    expect(await reissueEvidenceRequestLink({ requestId: REQUEST })).toEqual({ status: 'failed' });
    expect(await reissueEvidenceRequestLink({ requestId: 'r1' })).toEqual({ status: 'failed' });
  });
});

describe('resendEvidenceRequest (AIV-P1-170)', () => {
  const sent = {
    ...draft,
    status: 'sent',
    message: 'Hi Sara, could you share the cost dashboard?',
    candidateId: CANDIDATE,
  };
  beforeEach(() => {
    authorize.mockReset();
    evidence.getRequest.mockResolvedValue(sent);
    evidence.resendRequest.mockImplementation(
      async (_c: object, id: string, queue: (s: { request: { id: string }; portalToken: string }) => unknown) =>
        queue({ request: { id }, portalToken: 'tok_new' }),
    );
  });

  // SAFETY: mutation check: changed the resend policy to workspaceAction('candidate.view', …) -> this test failed
  it('Scenario: Sending again queues one email with the message as sent and a new link only', async () => {
    expect(await resendEvidenceRequest({ requestId: REQUEST })).toEqual({ status: 'sent' });
    expect(authorize).toHaveBeenCalledWith(ctx, 'candidate.create');
    expect(evidence.resendRequest).toHaveBeenCalledWith(ctx, REQUEST, expect.any(Function));
    expect(queueEmail).toHaveBeenCalledOnce();
    const [, email] = queueEmail.mock.calls[0] ?? [];
    expect(email).toMatchObject({
      template: 'evidence-request',
      to: 'sara.al.qahtani@example.com',
      causedBy: REQUEST,
      data: { jobTitle: 'Senior AI Engineer', message: sent.message, link: 'https://credalent.example/r/tok_new' },
    });
  });

  it('a hiring owner or an interviewer gets the 403 page and nothing is queued', async () => {
    authorize.mockRejectedValueOnce(new ForbiddenError());
    await expect(resendEvidenceRequest({ requestId: REQUEST })).rejects.toThrow('403');
    expect(evidence.resendRequest).not.toHaveBeenCalled();
    expect(queueEmail).not.toHaveBeenCalled();
  });

  it('a second press, no email on record, sending off or a malformed id sends nothing', async () => {
    evidence.resendRequest.mockRejectedValueOnce(new EvidenceError('request_status'));
    expect(await resendEvidenceRequest({ requestId: REQUEST })).toEqual({ status: 'alreadySent' });
    person.value = { emails: [] };
    expect(await resendEvidenceRequest({ requestId: REQUEST })).toEqual({ status: 'noEmail' });
    outbound.on = false;
    expect(await resendEvidenceRequest({ requestId: REQUEST })).toEqual({ status: 'failed' });
    expect(await resendEvidenceRequest({ requestId: 'r1' })).toEqual({ status: 'failed' });
    expect(queueEmail).not.toHaveBeenCalled();
  });
});
