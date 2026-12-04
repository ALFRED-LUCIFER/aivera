import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendClientDecisions } from './clientDecisions.ts';

// AIV-P2-014: the client's "Send decisions to the recruiter". The decisions module is replaced; its checks are proven
// against PostgreSQL in tests/integration/src/client-share.test.ts. Synthetic ids only.
const respond = vi.hoisted(() => vi.fn());
const queueEmail = vi.hoisted(() => vi.fn());
vi.mock('@/server/decisions', () => ({ getClientShares: () => ({ respond }) }));
vi.mock('@/server/notifications', () => ({
  getNotifications: () => ({ notifications: { queueEmail }, origin: 'https://credalent.example' }),
}));
vi.mock('@/server/auth', () => ({
  getIdentity: () => ({ getUser: async () => ({ email: 'layla.haddad@example.com', displayName: 'Layla Haddad' }) }),
}));

const SARA = '0190d4a2-0000-7000-8000-000000000021';
const input = (token: string) => ({ token, responses: [{ candidateId: SARA, choice: 'interview' }] });

beforeEach(() => {
  respond.mockReset();
  queueEmail.mockReset();
  respond.mockResolvedValue({ status: 'sent', respondedAt: new Date('2026-11-17T08:00:00.000Z') });
});

describe('sendClientDecisions', () => {
  it('passes the choices to the module and maps a dead or refused link to what the page says', async () => {
    expect(await sendClientDecisions(input('A'.repeat(43)))).toMatchObject({ status: 'sent' });
    expect(respond).toHaveBeenCalledWith(
      'A'.repeat(43),
      [{ candidateId: SARA, choice: 'interview' }],
      expect.any(Function),
    );
    respond.mockResolvedValue({ status: 'revoked' });
    expect(await sendClientDecisions(input('A'.repeat(43)))).toEqual({ status: 'gone' });
    respond.mockResolvedValue({ status: 'invalid' });
    expect(await sendClientDecisions(input('A'.repeat(43)))).toEqual({ status: 'failed' });
    expect(
      await sendClientDecisions({ token: 'B'.repeat(43), responses: [{ candidateId: SARA, choice: 'hire' }] }),
    ).toEqual({ status: 'failed' });
  });

  it('AIV-P2-015: queues one email to the recruiter who shared the link, from the client, linking to the pack', async () => {
    const share = {
      id: '0190d4a2-0000-7000-8000-000000000003',
      workspaceId: 'w1',
      packId: '0190d4a2-0000-7000-8000-000000000002',
      jobId: '0190d4a2-0000-7000-8000-000000000001',
      sharedBy: 'u1',
      clientName: 'CPO, Payments',
      clientEmail: 'cpo.payments@example.com',
      view: { workspace: 'Gulf Talent Partners', job: 'Senior AI Engineer', members: [] },
    };
    respond.mockImplementation(async (_token, _responses, alongside) => {
      await alongside('tx', share);
      return { status: 'sent', respondedAt: new Date() };
    });
    await sendClientDecisions(input('E'.repeat(43)));
    expect(queueEmail).toHaveBeenCalledTimes(1);
    expect(queueEmail).toHaveBeenCalledWith(
      { tx: 'tx', workspaceId: 'w1' },
      {
        template: 'client-responded',
        to: 'layla.haddad@example.com',
        causedBy: share.id,
        sender: {
          name: 'CPO, Payments',
          shortName: 'CPO, Payments',
          email: 'cpo.payments@example.com',
          workspace: 'Gulf Talent Partners',
        },
        data: {
          jobTitle: 'Senior AI Engineer',
          client: 'CPO, Payments',
          link: `https://credalent.example/app/jobs/${share.jobId}/packs/${share.packId}`,
        },
      },
    );
  });

  // SAFETY: mutation check: removed the `allow(token, …)` check -> this test failed (the 11th send reached the module)
  it('takes at most 10 sends a minute per link; another link keeps its own budget', async () => {
    const token = 'C'.repeat(43);
    for (let i = 0; i < 10; i++) await sendClientDecisions(input(token));
    respond.mockClear();
    expect(await sendClientDecisions(input(token))).toEqual({ status: 'limited' });
    expect(respond).not.toHaveBeenCalled();
    expect(await sendClientDecisions(input('D'.repeat(43)))).toMatchObject({ status: 'sent' });
  });
});
