import { EvidenceError } from '@credalent/evidence';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestEvidence } from './requestEvidence.ts';

// AIV-P1-235: request_evidence through the real `mcpWriteTool` guard. The modules are stand-ins (the confirmations a
// map); the send's single use, its email in the transaction and the `evidence_request.sent` entry with `via: connector`
// run on PostgreSQL in tests/integration/src/evidence-requests.test.ts ("From the assistant"). Synthetic cast (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e250';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c250';
const JOB = '0190d4a2-0000-7000-9000-000000002501';
const SARA = '0190d4a2-0000-7000-9000-0000000025aa';
const REQUEST = '0190d4a2-0000-7000-9000-000000002570';
const ORIGIN = 'https://app.credalent.example';
const PROFILE = `${ORIGIN}/app/candidates/${SARA}?job=${JOB}`;
const UNCONFIRMED = 'This preview has expired or changed. Ask me to prepare it again.';
const REFUSED = 'You do not have access to this. Ask your workspace admin.';
const EMAIL_OFF = "Email is off for this workspace. Open the request in Credalent to copy the candidate's link:";

const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'recruiter' as string, tx: {} };
const caller = { userId: AYESHA, grantId: 'grant-1', workspaceChosen: false, client: 'Claude' as const };

const confirmations = vi.hoisted(
  () => new Map<string, { userId: string; tool: string; input: string; used: boolean }>(),
);
const draft = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
const workspaces = vi.hoisted(() => ({
  activeWorkspace: async () => '0190d4a2-0000-7000-8000-00000000c250',
  listMyWorkspaces: async () => [
    { id: '0190d4a2-0000-7000-8000-00000000c250', name: 'Meridian Talent', status: 'active' },
  ],
  withWorkspace: vi.fn(),
  authorize: vi.fn(),
  getSettings: async () => ({ connectorEnabled: true, evidenceFollowUpAfterDays: 2, evidenceFollowUpMax: 2 }),
  getWorkspace: async () => ({ name: 'Meridian Talent' }),
  prepareConfirmation: vi.fn(),
  useConfirmation: vi.fn(),
}));
const evidence = vi.hoisted(() => ({
  getOpenRequest: vi.fn(),
  createDraftRequest: vi.fn(),
  draftRequestMessage: vi.fn(),
  saveRequestMessage: vi.fn(),
  sendRequests: vi.fn(),
}));
const fake = vi.hoisted(() => ({ outbound: true, queueEmail: vi.fn(), person: vi.fn(), applicants: vi.fn() }));
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
vi.mock('@/server/evidence', () => ({ getEvidence: () => evidence }));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ listApplicationsForJob: fake.applicants }) }));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({ getJob: async () => ({ id: JOB, clientId: null, title: 'Senior AI Engineer' }) }),
}));
vi.mock('@/server/people', () => ({ getCandidates: () => ({ getPerson: fake.person }) }));
vi.mock('@/server/notifications', () => ({
  getNotifications: () =>
    fake.outbound
      ? {
          origin: 'https://app.credalent.example',
          notifications: { queueEmail: fake.queueEmail, deleteUrl: () => 'https://credalent.example/l/delete/tok' },
        }
      : null,
  senderFor: async () => ({ name: 'Ayesha Perera', shortName: 'Ayesha', email: 'ayesha@example.com', workspace: 'M' }),
}));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const input = { candidateId: SARA, jobId: JOB };
const call = (args: object) => requestEvidence.call(caller, args);
const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;
const confirmationOf = (result: { structuredContent?: unknown }) =>
  (result.structuredContent as { confirmationId?: string } | undefined)?.confirmationId;

beforeEach(() => {
  vi.clearAllMocks();
  confirmations.clear();
  fake.outbound = true;
  ctx.role = 'recruiter';
  draft.value = {
    id: REQUEST,
    status: 'draft',
    message: null,
    items: [{ id: 'i1', claim: 'Designed the evaluation harness for the retrieval system', competencyId: 'c1' }],
    listedProfile: null,
    loginSourceId: null,
  };
  workspaces.withWorkspace.mockImplementation((_s: object, _id: string, fn: (c: object) => unknown) => fn({ ...ctx }));
  workspaces.authorize.mockImplementation(async (c: { role: string }) => {
    if (c.role !== 'admin' && c.role !== 'recruiter') throw new ForbiddenError();
  });
  workspaces.prepareConfirmation.mockImplementation(async (c: { userId: string }, tool: string, args: object) => {
    const id = `0190d4a2-0000-7000-a000-00000000000${confirmations.size}`;
    confirmations.set(id, { userId: c.userId, tool, input: JSON.stringify(args), used: false });
    return id;
  });
  workspaces.useConfirmation.mockImplementation(
    async (c: { userId: string }, id: string, tool: string, args: object) => {
      const found = confirmations.get(id);
      if (!found || found.used || found.userId !== c.userId || found.tool !== tool) return false;
      if (found.input !== JSON.stringify(args)) return false;
      found.used = true;
      return true;
    },
  );
  fake.applicants.mockResolvedValue([{ applicationId: 'a1', personId: SARA, displayName: 'Sara Al Qahtani' }]);
  fake.person.mockResolvedValue({ id: SARA, emails: ['sara.al.qahtani@example.com'] });
  evidence.getOpenRequest.mockImplementation(async () => (draft.value.id ? draft.value : null));
  evidence.createDraftRequest.mockImplementation(async () => draft.value);
  evidence.draftRequestMessage.mockImplementation(async (inWorkspace: (work: (c: object) => unknown) => unknown) => {
    await inWorkspace(async () => null);
    return {
      request: draft.value,
      drafted: { phrases: ['how you designed the evaluation harness'], examples: ['a design note', 'a repository'] },
    };
  });
  evidence.saveRequestMessage.mockImplementation(async (_c: object, _id: string, message: string) => {
    draft.value = { ...draft.value, message };
  });
  evidence.sendRequests.mockImplementation(async () => {
    if (draft.value.status !== 'draft') throw new EvidenceError('request_status');
    draft.value = { ...draft.value, status: 'sent' };
    return [{ request: draft.value, portalToken: 'synthetic-portal-token' }];
  });
});

describe('Feature: Request missing evidence from the assistant, sent only after a confirm', () => {
  // SAFETY: mutation check: the preview called sendRequests -> this test failed
  it('Scenario: The first call previews and sends nothing', async () => {
    const result = await call(input);
    expect(text(result)).toBe(
      [
        'Request evidence from Sara Al Qahtani for Senior AI Engineer. It asks for:',
        '1. Designed the evaluation harness for the retrieval system',
        'The message the candidate will read:',
        'Hi Sara,',
        '',
        'To complete your assessment for Senior AI Engineer, could you share anything that shows (1) how you designed ' +
          'the evaluation harness, for example a design note or a repository?',
        '',
        'A link or file is fine. Please remove anything confidential to your employer.',
        'Follow up automatically after 2 days, at most twice',
        "Sent to the candidate's email on file.",
        'Nothing is sent until you confirm.',
      ].join('\n'),
    );
    expect(confirmationOf(result)).toBeDefined();
    expect(evidence.sendRequests).not.toHaveBeenCalled();
    expect(fake.queueEmail).not.toHaveBeenCalled();
    // SAFETY: mutation check: the shown `candidate` given as her email address -> this test failed
    expect(JSON.stringify(result)).not.toMatch(/@example\.com|synthetic-portal-token|\/r\//);
  });

  it('Scenario: The confirm call sends and audits via the connector', async () => {
    const preview = await call(input);
    const done = await call({ ...input, confirmationId: confirmationOf(preview) });
    expect(text(done)).toContain('Sent to Sara Al Qahtani.');
    expect(evidence.sendRequests).toHaveBeenCalledOnce();
    expect(evidence.sendRequests).toHaveBeenCalledWith(expect.anything(), [
      expect.objectContaining({
        requestId: REQUEST,
        message: draft.value.message,
        followUp: true,
        channel: 'email',
        connector: { client: 'Claude', tool: 'request_evidence' },
      }),
    ]);
    // SAFETY: mutation check: the sent result text carried the portal token -> this test failed
    expect(JSON.stringify(done)).not.toMatch(/synthetic-portal-token|@example\.com/);
  });

  // SAFETY: mutation check: mcpWriteTool skipped useConfirmation -> this test failed (sent twice)
  it('Scenario: Confirming twice sends once', async () => {
    const preview = await call(input);
    await call({ ...input, confirmationId: confirmationOf(preview) });
    expect(text(await call({ ...input, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(evidence.sendRequests).toHaveBeenCalledOnce();
  });

  it('a message edited in Credalent after the preview makes the confirm stale, and nothing is sent', async () => {
    const preview = await call(input);
    draft.value = { ...draft.value, message: 'Edited in Credalent' };
    expect(text(await call({ ...input, confirmationId: confirmationOf(preview) }))).toBe(UNCONFIRMED);
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: the emailOff refusal removed from `prepared` -> the "outbound email is off" row failed
  it.each([
    ["the workspace's outbound email is off", () => (fake.outbound = false)],
    ['Sara has no email on file', () => fake.person.mockResolvedValue({ id: SARA, emails: [] })],
  ])('Scenario Outline: When Credalent cannot email: %s', async (_condition, given) => {
    const preview = await call(input);
    given();
    const result = await call({ ...input, confirmationId: confirmationOf(preview) });
    expect(text(result)).toBe(`${EMAIL_OFF} ${PROFILE}`);
    expect(evidence.sendRequests).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain('synthetic-portal-token');
  });

  it.each(['hiring_owner', 'interviewer'])('Scenario Outline: Who may request evidence: %s', async (role) => {
    const preview = await call(input);
    ctx.role = role;
    expect(text(await call({ ...input, confirmationId: confirmationOf(preview) }))).toBe(REFUSED);
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  it('saves the drafted message on the draft as the preview showed it, via the connector', async () => {
    await call(input);
    expect(evidence.saveRequestMessage).toHaveBeenCalledWith(expect.anything(), REQUEST, draft.value.message, {
      client: 'Claude',
      tool: 'request_evidence',
    });
  });

  const UNEDITED = `This message still quotes the candidate's claims word for word, so Credalent will not send it as it stands. Write it in Credalent: ${PROFILE}`;

  it('never sends the template unedited: with no drafted message it points to Credalent', async () => {
    evidence.draftRequestMessage.mockResolvedValue({ request: draft.value, drafted: null });
    const result = await call(input);
    expect(text(result)).toBe(UNEDITED);
    expect(confirmationOf(result)).toBeUndefined();
    expect(evidence.saveRequestMessage).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: the sendsTemplateUnedited check removed from `prepared` -> this test failed
  it('never sends a saved message that is still the template with a new greeting', async () => {
    const claim = 'Designed the evaluation harness for the retrieval system';
    draft.value = {
      ...draft.value,
      message: `Dear Sara,\n\nTo complete your assessment for Senior AI Engineer, could you share anything that shows the work behind this point?\n(1) “${claim}”`,
    };
    const preview = await call(input);
    expect(text(preview)).toBe(UNEDITED);
    expect(confirmationOf(preview)).toBeUndefined();
    expect(evidence.sendRequests).not.toHaveBeenCalled();
  });

  it('sends a request with no claim to quote (the listed GitHub profile only) on the template, as the app does', async () => {
    draft.value = { ...draft.value, items: [], listedProfile: { url: 'https://code.credalent.example/sara' } };
    evidence.draftRequestMessage.mockResolvedValue({ request: draft.value, drafted: null });
    const result = await call(input);
    expect(text(result)).toContain('Your CV lists a GitHub profile we could not open.');
    expect(confirmationOf(result)).toBeDefined();
  });

  it('says so when nothing rests on a claim, and when a request was sent already', async () => {
    draft.value = {};
    evidence.createDraftRequest.mockRejectedValue(new EvidenceError('nothing_to_request'));
    expect(text(await call(input))).toBe(
      'Nothing rests on a claim for Sara Al Qahtani on this job, so there is nothing to request.',
    );
    evidence.getOpenRequest.mockResolvedValue({ id: REQUEST, status: 'sent' });
    expect(text(await call(input))).toBe(
      `Sara Al Qahtani already has a request sent for this job. Open it in Credalent: ${PROFILE}`,
    );
  });
});
