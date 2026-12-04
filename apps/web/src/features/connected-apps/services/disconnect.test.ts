import { ForbiddenError, type Role, type WorkspaceContext } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { disconnectApp } from './disconnect.ts';

// AIV-P1-228: the "Disconnect" server action's own gate, with the workspace context faked. The module's rule (only the
// user's own live grant is revoked), on PostgreSQL, is tests/integration/src/oauth.test.ts. Synthetic opaque ids only.
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const AYESHA = '0190d4a2-0000-7000-8000-0000000000a1';
const ZAID = '0190d4a2-0000-7000-8000-0000000000a2';
const GRANT = '0190d4a2-0000-7000-8000-00000000c1a0';
const fake = vi.hoisted(() => ({
  userId: '',
  role: 'recruiter' as Role,
  owner: '',
  revokeGrantOf: vi.fn(),
  record: vi.fn(),
}));
const ctx = () =>
  ({ userId: fake.userId, workspaceId: W1, role: fake.role, status: 'active', tx: {} }) as WorkspaceContext;
vi.mock('@credalent/observability', () => ({
  annotateSpan: vi.fn(),
  withSpan: (_: string, fn: () => unknown) => fn(),
}));
vi.mock('@/server/auth', () => ({ getSessionUserId: async () => fake.userId, getIdentity: () => ({}) }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@credalent/audit/composition', () => ({ createAudit: () => ({}) }));
vi.mock('@credalent/workspaces/composition', () => ({
  createWorkspaces: () => ({
    activeWorkspace: async () => W1,
    withWorkspace: (_s: unknown, _w: string, fn: (c: WorkspaceContext) => unknown) => fn(ctx()),
    // The module's rule: `member.self` is every role's.
    authorize: async (_c: WorkspaceContext, action: string) => {
      if (action !== 'member.self') throw new ForbiddenError();
    },
  }),
}));
vi.mock('@/server/oauth', () => ({ getOAuth: () => ({ revokeGrantOf: fake.revokeGrantOf }) }));
vi.mock('@/server/operator', () => ({ getAudit: () => ({ record: fake.record }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT;${to}`);
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  fake.userId = AYESHA;
  fake.owner = AYESHA;
  // The module's rule: only the grant's own user revokes it.
  fake.revokeGrantOf.mockImplementation(async (userId: string) => userId === fake.owner);
});

describe('disconnectApp', () => {
  it.each(['admin', 'recruiter', 'hiring_owner', 'interviewer'] as const)(
    'Scenario: Disconnect stops the assistant: a %s revokes their own grant, audited user_revoked',
    async (role) => {
      fake.role = role;
      await disconnectApp({ grantId: GRANT });
      expect(fake.revokeGrantOf).toHaveBeenCalledWith(AYESHA, GRANT, ctx());
      expect(fake.record).toHaveBeenCalledWith(
        { tx: ctx().tx, workspaceId: W1, actor: { type: 'user', id: AYESHA } },
        {
          action: 'connector.grant_revoked',
          subject: { type: 'member', id: AYESHA },
          note: 'user_revoked',
          after: { grantId: GRANT },
        },
      );
    },
  );

  // SAFETY: mutation check: dropped `throw new ForbiddenError()` after a false revokeGrantOf -> this test failed (it resolved and audited)
  it("Scenario: Nobody revokes another person's grant: Zaid's call with Ayesha's grant id is refused, nothing audited", async () => {
    fake.userId = ZAID;
    await expect(disconnectApp({ grantId: GRANT })).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(fake.revokeGrantOf).toHaveBeenCalledWith(ZAID, GRANT, ctx());
    expect(fake.record).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a grant id before anything runs', async () => {
    await expect(disconnectApp({ grantId: 'not-a-grant' })).rejects.toThrow();
    expect(fake.revokeGrantOf).not.toHaveBeenCalled();
  });
});
