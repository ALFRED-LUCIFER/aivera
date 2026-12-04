import { EvidenceError } from '@credalent/evidence';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveDuplicate } from './resolveDuplicate.ts';

// AIV-P1-133: the "Resolve" action. Evidence is replaced; its roles, the audit entry and row-level security are proven
// against PostgreSQL in tests/integration/src/evidence.test.ts.
const FLAG = '0190d4a2-0000-7000-8000-0000000f1a90';
const input = { flagId: FLAG, resolution: 'shared_group_project' };
const ctx = {};
const evidence = vi.hoisted(() => ({ resolveDuplicateFlag: vi.fn() }));
const logged = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));
vi.mock('@/server/evidence', () => ({ getEvidence: () => evidence }));
vi.mock('@credalent/observability', () => ({ log: logged }));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (c: object) => unknown) => ({ value: await fn(ctx) }),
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

beforeEach(() => vi.clearAllMocks());

describe('the "Resolve" action', () => {
  it('resolves the flag with the reason picked, and logs the flag id only', async () => {
    expect(await resolveDuplicate(input)).toEqual({ ok: true });
    expect(evidence.resolveDuplicateFlag).toHaveBeenCalledWith(ctx, FLAG, 'shared_group_project');
    const lines = JSON.stringify(logged.info.mock.calls);
    expect(lines).toContain(FLAG);
    // SAFETY: mutation check: added `name: 'Maria Santos'` to the log line -> this test failed
    for (const leak of ['label', 'name', 'Maria', 'Santos']) expect(lines).not.toContain(leak);
  });

  it.each([
    { flagId: 'not-a-uuid', resolution: 'shared_group_project' },
    { flagId: FLAG, resolution: 'cheating' },
    { ...input, candidateName: 'Maria Santos' },
  ])('refuses %o before any write: opaque ids and a listed reason only', async (bad) => {
    expect(await resolveDuplicate(bad)).toEqual({ ok: false });
    expect(evidence.resolveDuplicateFlag).not.toHaveBeenCalled();
  });

  // Proves the action shows a refusal as the 403 page. The authorisation itself is evidence's `authorize(ctx, 'candidate.create')`,
  // mutation-checked in tests/integration/src/evidence.test.ts ("Hassan, a hiring owner" and "Lina, an interviewer", "gets 403").
  // SAFETY: mutation check: removed `if (error instanceof ForbiddenError) forbidden()` -> this test failed (ok: false, not the 403 page)
  it('a hiring owner or interviewer, refused by evidence, gets the 403 page and nothing changes', async () => {
    evidence.resolveDuplicateFlag.mockRejectedValueOnce(new ForbiddenError());
    await expect(resolveDuplicate(input)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
  });

  it("another workspace's flag is not found", async () => {
    evidence.resolveDuplicateFlag.mockRejectedValueOnce(new EvidenceError('flag_not_found'));
    await expect(resolveDuplicate(input)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;404');
  });
});
