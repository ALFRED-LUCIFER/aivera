import { PackError } from '@credalent/decisions';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recordDecisions } from './recordDecisions.ts';

// AIV-P2-012: the action a recruiter records a pack's decisions with (AIV-P1-217). Decisions is replaced; its checks are proven
// against PostgreSQL in tests/integration/src/decisions.test.ts and record-decisions.test.ts. Synthetic ids only.
const id = (n: number) => `0190d4a2-0000-7000-8000-${String(n).padStart(12, '0')}`;
const PACK = id(2);
const [SARA, HUDA] = [id(21), id(22)];
const WHY = 'Strong on the two heaviest competencies.';
const NOW = new Date('2026-11-18T09:30:00.000Z');
const decisions = { recordDecisions: vi.fn() };
vi.mock('@/server/decisions', () => ({ getDecisions: () => decisions }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (ctx: object) => unknown) => ({ value: await fn({}) }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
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

const HUDA_WHY = 'Mandatory product judgement evidence requested first.';
const input = (reason = WHY) => ({
  packId: PACK,
  decisions: [
    { candidateId: SARA, decision: 'advance', reason },
    { candidateId: HUDA, decision: 'hold', reason: HUDA_WHY },
  ],
});

beforeEach(() => {
  vi.clearAllMocks();
  decisions.recordDecisions.mockResolvedValue({ decidedAt: NOW });
});

describe('recordDecisions', () => {
  // AIV-P1-272: each candidate's own reason is that candidate's note.
  // SAFETY: mutation check: put the first decision's reason on every decision in the action -> this test failed (Huda's
  // note read Sara's reason)
  it("Scenario: Each decision is audited with its own reason: each reason, trimmed, is its decision's note", async () => {
    expect(await recordDecisions(input(`  ${WHY} `))).toEqual({ ok: true, decidedAt: NOW });
    expect(decisions.recordDecisions).toHaveBeenCalledWith(
      {},
      {
        packId: PACK,
        decisions: [
          { candidateId: SARA, decision: 'advance', note: WHY },
          { candidateId: HUDA, decision: 'hold', note: HUDA_WHY },
        ],
      },
    );
  });

  it('Scenario: The old one-reason request is refused, and so is a decision with no reason of its own', async () => {
    const bare = input().decisions.map(({ candidateId, decision }) => ({ candidateId, decision }));
    for (const old of [
      { packId: PACK, decisions: bare, reason: WHY },
      { packId: PACK, decisions: bare },
      { ...input(), reason: WHY },
      { packId: PACK, decisions: [input().decisions[0], { ...input().decisions[1], reason: 'x'.repeat(1001) }] },
    ])
      expect(await recordDecisions(old)).toEqual({ ok: false, error: 'invalid' });
    expect(decisions.recordDecisions).not.toHaveBeenCalled();
  });

  it('Scenario: The server refuses anyone else: the module refuses anyone else, and the request gets the 403 page', async () => {
    decisions.recordDecisions.mockRejectedValue(new ForbiddenError());
    await expect(recordDecisions(input())).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
  });

  it('a pack already decided, another workspace’s pack, a missing reason or decision value, and a failure', async () => {
    decisions.recordDecisions.mockRejectedValueOnce(new PackError('pack_decided'));
    expect(await recordDecisions(input())).toEqual({ ok: false, error: 'decided' });
    decisions.recordDecisions.mockRejectedValueOnce(new PackError('pack_not_found'));
    await expect(recordDecisions(input())).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
    decisions.recordDecisions.mockRejectedValueOnce(new Error('connection reset'));
    expect(await recordDecisions(input())).toEqual({ ok: false, error: 'failed' });
    decisions.recordDecisions.mockClear();
    expect(await recordDecisions(input('  '))).toEqual({ ok: false, error: 'invalid' });
    expect(
      await recordDecisions({ ...input(), decisions: [{ candidateId: SARA, decision: 'reject', reason: WHY }] }),
    ).toEqual({ ok: false, error: 'invalid' });
    expect(decisions.recordDecisions).not.toHaveBeenCalled();
  });
});
