import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sendClientDecisions } from './clientDecisions.ts';

// AIV-P2-014: the client's "Send decisions to the recruiter". The decisions module is replaced; its checks are proven
// against PostgreSQL in tests/integration/src/client-share.test.ts. Synthetic ids only.
const respond = vi.hoisted(() => vi.fn());
vi.mock('@/server/decisions', () => ({ getClientShares: () => ({ respond }) }));

const SARA = '0190d4a2-0000-7000-8000-000000000021';
const input = (token: string) => ({ token, responses: [{ candidateId: SARA, choice: 'interview' }] });

beforeEach(() => {
  respond.mockReset();
  respond.mockResolvedValue({ status: 'sent', respondedAt: new Date('2026-11-17T08:00:00.000Z') });
});

describe('sendClientDecisions', () => {
  it('passes the choices to the module and maps a dead or refused link to what the page says', async () => {
    expect(await sendClientDecisions(input('A'.repeat(43)))).toMatchObject({ status: 'sent' });
    expect(respond).toHaveBeenCalledWith('A'.repeat(43), [{ candidateId: SARA, choice: 'interview' }]);
    respond.mockResolvedValue({ status: 'revoked' });
    expect(await sendClientDecisions(input('A'.repeat(43)))).toEqual({ status: 'gone' });
    respond.mockResolvedValue({ status: 'invalid' });
    expect(await sendClientDecisions(input('A'.repeat(43)))).toEqual({ status: 'failed' });
    expect(
      await sendClientDecisions({ token: 'B'.repeat(43), responses: [{ candidateId: SARA, choice: 'hire' }] }),
    ).toEqual({ status: 'failed' });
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
