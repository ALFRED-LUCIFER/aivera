import { recordFallback, SchemaMismatch } from '@credalent/ai';
import type { InWorkspace, WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { recordNotDelivered, requestUseCases, type EvidenceRequestView, type RequestPorts } from './requests.ts';

// The fallback count goes to telemetry (AIV-P1-125); the span itself is checked in packages/ai citations.test.ts.
vi.mock('@credalent/ai', async (original) => ({
  ...(await original<typeof import('@credalent/ai')>()),
  recordFallback: vi.fn(async () => {}),
}));

// AIV-P1-038: what a draft's message is drafted from. The store, the audit and row-level security are proven against
// PostgreSQL in tests/integration/src/evidence-requests.test.ts. Synthetic cast only.
const ctx = { workspaceId: 'w1', userId: 'u1', tx: {} } as unknown as WorkspaceContext;
// The read step in the one fake transaction (AIV-P1-169).
const inCtx: InWorkspace = (work) => work(ctx);
/** `draftAsks` as the composition gives it: reads in the step, then the call `ask`, made with no transaction. */
const asking = (ask: (sources: unknown) => Promise<unknown>) => vi.fn(async () => ask) as never;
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
  followUpsSent: 0,
  sentAt: null,
  sentChannel: 'email',
  createdAt: new Date('2026-11-20T09:00:00.000Z'),
  items: [
    { competencyId: 'c-arabic', itemId: 'i-arabic', claim: 'States they built a Gulf Arabic evaluation set.' },
    { competencyId: 'c-cost', itemId: 'i-cost', claim: 'Cut the cost per request by 40%.' },
  ],
  listedProfile: null,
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
    // The workspace follows up after 3 days, at most once (AIV-P1-107): not the draft's default.
    followUpSettings: async () => ({ afterDays: 3, maxCount: 1 }),
    ...over,
  } as RequestPorts);

describe('draftRequestMessage', () => {
  it("sends each item's claim, with what would show it for its own competency only", async () => {
    const ask = vi.fn(async () => ({ phrases: ['a', 'b'], examples: ['a document', 'a write-up'] }));
    const draftAsks = asking(ask);
    const result = await useCases({ draftAsks }).draftRequestMessage(inCtx, 'r1');
    expect(draftAsks).toHaveBeenCalledWith(ctx, 'sara');
    expect(ask).toHaveBeenCalledWith([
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
    const ask = vi.fn(async () => ({ phrases: ['a', 'b'], examples: ['a document'] }));
    const draftAsks = asking(ask);
    await useCases({ draftAsks, requestStoreFor: () => ({ get: async () => twice }) as never }).draftRequestMessage(
      inCtx,
      'r1',
    );
    expect(ask).toHaveBeenCalledWith([
      {
        itemId: 'i-rag',
        text: 'Built and run the retrieval-augmented support assistant.\nEvidence that would show it: A billing export from before and after.',
      },
      { itemId: 'i-arabic', text: 'States they built a Gulf Arabic evaluation set.' },
    ]);
  });

  // SAFETY: mutation check: rethrew the model's error in draftRequestMessage -> this test failed
  // AIV-P1-173: an answer the checks reject on both attempts (SchemaMismatch) is the template too, nothing saved.
  it.each([
    new SyntaxError('Cut the cost per request by 40%.'),
    new SchemaMismatch('evidence.draftRequest', ['asks:ask_count', 'asks.2.citations.0.sourceId:citation_not_item']),
  ])('a failed call ($name) is the template, logged with the request id and the error name only', async (error) => {
    const logDraftFailed = vi.fn();
    const setMessage = vi.fn();
    const store = () => ({ get: async () => draft, setMessage }) as never;
    const draftAsks = asking(async () => Promise.reject(error));
    const result = await useCases({ draftAsks, logDraftFailed, requestStoreFor: store }).draftRequestMessage(
      inCtx,
      'r1',
    );
    expect(result.drafted).toBeNull();
    expect(setMessage).not.toHaveBeenCalled();
    expect(logDraftFailed).toHaveBeenCalledExactlyOnceWith('r1', error.name);
    // SAFETY: mutation check: removed recordFallback from draftRequestMessage's catch -> this assertion failed
    expect(recordFallback).toHaveBeenLastCalledWith('evidence.draftRequest', ctx.workspaceId, 'job');
  });

  it('a saved message, or an app with no AI, is drafted by nobody', async () => {
    const draftAsks = vi.fn();
    const saved = { ...draft, message: 'Hi Sara,' };
    const store = () => ({ get: async () => saved }) as never;
    expect((await useCases({ draftAsks, requestStoreFor: store }).draftRequestMessage(inCtx, 'r1')).drafted).toBeNull();
    expect(draftAsks).not.toHaveBeenCalled();
    expect((await useCases({}).draftRequestMessage(inCtx, 'r1')).drafted).toBeNull();
  });
});

describe('The model is asked with no transaction open (AIV-P1-169)', () => {
  // SAFETY: mutation check: ran `ask(sources)` inside an inWorkspace step in draftRequestMessage -> this test failed
  it('the read step has ended before the model is asked', async () => {
    const events: string[] = [];
    const step: InWorkspace = async (work) => {
      events.push('open');
      const value = await work(ctx);
      events.push('close');
      return value;
    };
    const draftAsks = asking(async () => {
      events.push('ask');
      return { phrases: ['a', 'b'], examples: ['a document'] };
    });
    await useCases({ draftAsks }).draftRequestMessage(step, 'r1');
    expect(events).toEqual(['open', 'close', 'ask']);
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
    await expect(cases.draftRequestMessage(inCtx, 'r1')).rejects.toBe(refused);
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
          setEmailMessage: async () => undefined,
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
        channel: 'email' as const,
        queueEmail: async () => {
          calls.push(`email ${requestId}`);
          return { messageId: `m-${requestId}` };
        },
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

describe('A request sent by a copied link (AIV-P1-204)', () => {
  const at = new Date('2026-11-30T09:00:00.000Z');
  const ports = (store: object, audit = vi.fn()) => ({
    requestStoreFor: () => store as never,
    publishRequestEvent: async () => undefined,
    audit,
    newToken: () => ({ token: 'new-token', hash: 'b'.repeat(64) }),
    now: () => at,
  });

  it('a link send queues nothing, is never followed up, and records its channel last in the audit', async () => {
    const setStatus = vi.fn(async () => true);
    const insertToken = vi.fn(async () => undefined);
    const audit = vi.fn();
    const [sent] = await useCases(ports({ get: async () => draft, setStatus, insertToken }, audit)).sendRequests(ctx, [
      { requestId: 'r1', message: 'Hi Sara,', followUp: true, channel: 'link' },
    ]);
    expect(setStatus).toHaveBeenCalledWith('w1', 'r1', 'draft', 'sent', {
      sentAt: at,
      message: 'Hi Sara,',
      followUpAfterDays: 3,
      followUpMaxCount: 0,
      sentChannel: 'link',
    });
    expect(insertToken).toHaveBeenCalledWith('w1', 'r1', 'b'.repeat(64), new Date('2026-12-30T09:00:00.000Z'), at);
    expect(sent?.portalToken).toBe('new-token');
    expect(audit).toHaveBeenCalledWith(ctx, {
      action: 'evidence_request.sent',
      subject: { type: 'evidence_request', id: 'r1' },
      before: { status: 'draft' },
      after: { status: 'sent', followUpAfterDays: 3, followUpMaxCount: 0, channel: 'link' },
    });
  });

  // SAFETY: mutation check: `policy.maxCount` replaced by the draft's `found.followUpMaxCount` -> this test failed (2)
  it("an emailed send stores the workspace's policy at the send, as its preview stated (AIV-P1-107)", async () => {
    const setStatus = vi.fn(async () => true);
    const audit = vi.fn();
    const queueEmail = vi.fn(async () => ({ messageId: 'm1' }));
    const setEmailMessage = vi.fn(async () => undefined);
    await useCases(
      ports({ get: async () => draft, setStatus, insertToken: async () => undefined, setEmailMessage }, audit),
    ).sendRequests(ctx, [{ requestId: 'r1', message: 'Hi Sara,', followUp: true, channel: 'email', queueEmail }]);
    expect(setStatus).toHaveBeenCalledWith('w1', 'r1', 'draft', 'sent', {
      sentAt: at,
      message: 'Hi Sara,',
      followUpAfterDays: 3,
      followUpMaxCount: 1,
      sentChannel: 'email',
    });
    expect(queueEmail).toHaveBeenCalledOnce();
    // AIV-P1-170: the email's id is kept, so only its own failure is recorded on the request.
    expect(setEmailMessage).toHaveBeenCalledWith('w1', 'r1', 'm1');
    expect(audit).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ after: expect.objectContaining({ followUpMaxCount: 1 }) }),
    );
  });

  const linked = { ...draft, status: 'opened' as const, sentChannel: 'link' as const, sentAt: at };

  it('"Make a new link" replaces the current token only, returns the new one once, and audits it last', async () => {
    const calls: string[] = [];
    const replaceToken = vi.fn(async () => {
      calls.push('replace');
      return true;
    });
    const audit = vi.fn(async () => void calls.push('audit'));
    const store = { get: async () => linked, tokenHash: async () => 'a'.repeat(64), replaceToken };
    const issued = await useCases(ports(store, audit)).reissuePortalLink(ctx, 'r1');
    expect(issued.portalToken).toBe('new-token');
    expect(replaceToken).toHaveBeenCalledWith(
      'w1',
      'r1',
      'a'.repeat(64),
      'b'.repeat(64),
      new Date('2026-12-30T09:00:00.000Z'),
      at,
    );
    expect(calls).toEqual(['replace', 'audit']);
    expect(audit).toHaveBeenCalledWith(ctx, {
      action: 'evidence_request.link_reissued',
      subject: { type: 'evidence_request', id: 'r1' },
      after: { status: 'opened', channel: 'link' },
    });
  });

  // SAFETY: mutation check: removed `found.sentChannel !== 'link' ||` from reissuePortalLink -> this test failed
  it.each([
    ['an emailed request', { ...linked, sentChannel: 'email' as const }, true],
    ['an answered one', { ...linked, status: 'answered' as const }, true],
    ['a racing second reissue', linked, false],
  ])('%s gets no new link and nothing is audited', async (_, found, replaced) => {
    const audit = vi.fn();
    const replaceToken = vi.fn(async () => replaced);
    const store = { get: async () => found, tokenHash: async () => 'a'.repeat(64), replaceToken };
    await expect(useCases(ports(store, audit)).reissuePortalLink(ctx, 'r1')).rejects.toMatchObject({
      code: 'request_status',
    });
    expect(audit).not.toHaveBeenCalled();
  });

  it('a refused member (a hiring owner, an interviewer) gets no new link', async () => {
    const refused = new Error('Forbidden');
    const replaceToken = vi.fn();
    const cases = useCases({
      ...ports({ get: async () => linked, replaceToken }),
      authorize: async () => Promise.reject(refused),
    });
    await expect(cases.reissuePortalLink(ctx, 'r1')).rejects.toBe(refused);
    expect(replaceToken).not.toHaveBeenCalled();
  });
});

// AIV-P1-210: the candidate's GitHub profile expansions, and a send's ports over one found request.
const expansion = (id: string, login: string, status: 'pending' | 'expanded' | 'not_expandable') => ({
  workspaceId: 'w1',
  id,
  candidateId: 'maria',
  login,
  synthetic: true,
  status,
  queued: 0,
});
const sendPorts = (found: EvidenceRequestView, removeListedProfile = vi.fn(async () => undefined)) => ({
  removeListedProfile,
  cases: useCases({
    requestStoreFor: () =>
      ({
        get: async () => found,
        removeListedProfile,
        setStatus: async () => true,
        insertToken: async () => undefined,
      }) as never,
    publishRequestEvent: async () => undefined,
    audit: vi.fn(),
    newToken: () => ({ token: 't', hash: 'h' }),
    now: () => new Date('2026-11-20T09:00:00.000Z'),
  }),
});
const create = (
  expansions: ReturnType<typeof expansion>[],
  claims: unknown[] = [],
  loginSource: string | null = null,
) => {
  const insert = vi.fn(async () => undefined);
  const audit = vi.fn();
  const cases = useCases({
    storeFor: () => ({ list: async () => claims }) as never,
    requestStoreFor: () => ({ insert, loginCappedSource: async () => loginSource }) as never,
    profileStoreFor: () => ({ listForCandidate: async () => expansions }),
    audit,
    newId: () => 'r9',
    now: () => new Date('2026-11-20T09:00:00.000Z'),
  });
  return { insert, audit, run: () => cases.createDraftRequest(ctx, { candidateId: 'maria', jobId: 'job' }) };
};

describe('A listed GitHub profile is its own request item (AIV-P1-210)', () => {
  it('a candidate whose only gap is the listed profile gets a draft with the one listed-profile item', async () => {
    const { insert, audit, run } = create([expansion('e1', 'maria-santos-credalent-example', 'not_expandable')]);
    const made = await run();
    expect(made).toMatchObject({ items: [], listedProfile: { expansionId: 'e1' } });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ id: 'r9' }), [], 'e1');
    expect(audit).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ after: expect.objectContaining({ items: 0, listedProfile: true }) }),
    );
  });

  it('only a not_expandable expansion is asked for, and at most one per request', async () => {
    const two = create([
      expansion('e1', 'a-credalent-example', 'not_expandable'),
      expansion('e2', 'b-credalent-example', 'not_expandable'),
    ]);
    expect((await two.run()).listedProfile).toEqual({ expansionId: 'e1', login: 'a-credalent-example' });
    for (const status of ['pending', 'expanded'] as const)
      await expect(create([expansion('e3', 'c-credalent-example', status)]).run()).rejects.toMatchObject({
        code: 'nothing_to_request',
      });
  });

  it('a draft asking only for the listed profile is not sent to the model: the template asks for the repository', async () => {
    const draftAsks = vi.fn();
    const only = { ...draft, items: [], listedProfile: { expansionId: 'e1', login: 'maria-santos-credalent-example' } };
    const store = () => ({ get: async () => only }) as never;
    expect((await useCases({ draftAsks, requestStoreFor: store }).draftRequestMessage(inCtx, 'r1')).drafted).toBeNull();
    expect(draftAsks).not.toHaveBeenCalled();
  });

  const withProfile = { ...draft, listedProfile: { expansionId: 'e1', login: 'maria-santos-credalent-example' } };
  const send = { requestId: 'r1', message: 'Hi Maria,', followUp: false, channel: 'link' as const };

  it('left out, the item is removed before the send and the request keeps its claim items only', async () => {
    const { cases, removeListedProfile } = sendPorts(withProfile);
    const [sent] = await cases.sendRequests(ctx, [{ ...send, withoutListedProfile: true }]);
    expect(removeListedProfile).toHaveBeenCalledWith('w1', 'r1');
    expect(sent?.request).toMatchObject({ items: draft.items, listedProfile: null });
  });

  it('kept, nothing is removed; and the only item cannot be left out', async () => {
    const kept = sendPorts(withProfile);
    await kept.cases.sendRequests(ctx, [send]);
    expect(kept.removeListedProfile).not.toHaveBeenCalled();
    const only = sendPorts({ ...withProfile, items: [] });
    await expect(only.cases.sendRequests(ctx, [{ ...send, withoutListedProfile: true }])).rejects.toMatchObject({
      code: 'nothing_to_request',
    });
    expect(only.removeListedProfile).not.toHaveBeenCalled();
  });
});

describe('An email that was not delivered (AIV-P1-170)', () => {
  const at = new Date('2026-11-21T09:00:00.000Z');
  const undelivered: EvidenceRequestView = {
    ...draft,
    status: 'sent',
    message: 'Hi Sara, could you share the evaluation set?',
    sentAt: new Date('2026-11-20T09:00:00.000Z'),
    deliveryFailure: 'bounced',
    deliveryFailedAt: at,
  };
  const event = { messageId: 'm1', causedBy: 'r1', template: 'evidence-request', status: 'bounced' as const };

  it('is recorded for an evidence request only, against its latest email', async () => {
    const markNotDelivered = vi.fn(async () => true);
    const ports = { requestStoreFor: () => ({ markNotDelivered }) as never };
    expect(await recordNotDelivered(ports, {} as never, 'w1', event, at)).toBe(true);
    expect(markNotDelivered).toHaveBeenCalledExactlyOnceWith('w1', 'r1', 'm1', 'bounced', at);
    for (const template of ['evidence-request-reminder', 'member-invitation', 'interview-invitation'])
      expect(await recordNotDelivered(ports, {} as never, 'w1', { ...event, template }, at)).toBe(false);
    expect(markNotDelivered).toHaveBeenCalledOnce();
  });

  const resendPorts = (found: EvidenceRequestView, cleared = true) => {
    const calls: string[] = [];
    const track =
      <T>(name: string, value: T) =>
      async () => {
        calls.push(name);
        return value;
      };
    const audit = vi.fn(async () => void calls.push('audit'));
    const queueEmail = vi.fn(async () => {
      calls.push('email');
      return { messageId: 'm2' };
    });
    const cases = useCases({
      requestStoreFor: () =>
        ({
          get: async () => found,
          clearNotDelivered: track('clear', cleared),
          tokenHash: async () => 'a'.repeat(64),
          replaceToken: track('token', true),
          setEmailMessage: vi.fn(track('message', undefined)),
        }) as never,
      audit,
      newToken: () => ({ token: 'new-token', hash: 'b'.repeat(64) }),
      now: () => at,
    });
    return { calls, audit, queueEmail, resend: () => cases.resendRequest(ctx, 'r1', queueEmail) };
  };

  it('"Send again" queues one email with the message as sent and a new link, and audits it last', async () => {
    const { calls, audit, queueEmail, resend } = resendPorts(undelivered);
    const sent = await resend();
    expect(sent.portalToken).toBe('new-token');
    expect(queueEmail).toHaveBeenCalledExactlyOnceWith({
      request: expect.objectContaining({ message: undelivered.message, deliveryFailure: null }),
      portalToken: 'new-token',
    });
    expect(calls).toEqual(['clear', 'token', 'email', 'message', 'audit']);
    expect(audit).toHaveBeenCalledWith(ctx, {
      action: 'evidence_request.resent',
      subject: { type: 'evidence_request', id: 'r1' },
      before: { status: 'not_delivered', failure: 'bounced' },
      after: { status: 'sent' },
    });
  });

  // SAFETY: mutation check: removed the clearNotDelivered compare-and-set from resendRequest -> this test failed (a second email)
  it('a second press after the first cleared the failure sends nothing', async () => {
    const { queueEmail, audit, resend } = resendPorts(undelivered, false);
    await expect(resend()).rejects.toMatchObject({ code: 'request_status' });
    expect(queueEmail).not.toHaveBeenCalled();
    expect(audit).not.toHaveBeenCalled();
  });

  it.each([
    ['a delivered request', { ...undelivered, deliveryFailure: null, deliveryFailedAt: null }],
    ['a draft', { ...undelivered, status: 'draft' as const, sentAt: null }],
    ['a closed request', { ...undelivered, status: 'closed' as const }],
    ['a copied-link request', { ...undelivered, sentChannel: 'link' as const }],
  ])('%s is not sent again', async (_, found) => {
    const { queueEmail, calls, resend } = resendPorts(found);
    await expect(resend()).rejects.toMatchObject({ code: 'request_status' });
    expect(queueEmail).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it('a refused member (a hiring owner, an interviewer) sends nothing', async () => {
    const refused = new Error('Forbidden');
    const queueEmail = vi.fn();
    const cases = useCases({ authorize: async () => Promise.reject(refused) });
    await expect(cases.resendRequest(ctx, 'r1', queueEmail)).rejects.toBe(refused);
    await expect(cases.listUndeliveredRequests(ctx)).rejects.toBe(refused);
    expect(queueEmail).not.toHaveBeenCalled();
  });
});

// AIV-P1-187: a CV-profile repository held down only by the missing login is asked about; the answer lifts no cap.
describe('Confirm the GitHub login on your CV (AIV-P1-187)', () => {
  it('a candidate whose only gap is the login gets a draft asking for it, audited without the login', async () => {
    const { insert, audit, run } = create([], [], 'src-qa-suite');
    const made = await run();
    expect(made).toMatchObject({ items: [], listedProfile: null, loginSourceId: 'src-qa-suite' });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ loginSourceId: 'src-qa-suite' }), [], null);
    expect(audit).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ after: expect.objectContaining({ items: 0, confirmLogin: true }) }),
    );
  });

  it('with no such repository, no claim and no listed profile there is nothing to request', async () => {
    await expect(create([], [], null).run()).rejects.toMatchObject({ code: 'nothing_to_request' });
  });
});
