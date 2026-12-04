import { ForbiddenError, type Role, type WorkspaceContext } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setConnector } from './setConnector.ts';

// AIV-P1-227: the "Turn on" server action's own gate, with the workspace context faked. The module's own check, on
// PostgreSQL, is tests/integration/src/workspaces.test.ts. Synthetic opaque ids only.
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const fake = vi.hoisted(() => ({ role: 'admin' as Role, authorize: vi.fn(), setConnector: vi.fn() }));
const ctx = () => ({ userId: 'u1', workspaceId: W1, role: fake.role, status: 'active', tx: {} }) as WorkspaceContext;
vi.mock('@credalent/observability', () => ({
  annotateSpan: vi.fn(),
  withSpan: (_: string, fn: () => unknown) => fn(),
}));
vi.mock('@/server/auth', () => ({ getSessionUserId: async () => 'u1', getIdentity: () => ({}) }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@credalent/audit/composition', () => ({ createAudit: () => ({}) }));
vi.mock('@credalent/workspaces/composition', () => ({
  createWorkspaces: () => ({
    activeWorkspace: async () => W1,
    withWorkspace: (_s: unknown, _w: string, fn: (c: WorkspaceContext) => unknown) => fn(ctx()),
    authorize: fake.authorize,
    setConnector: fake.setConnector,
  }),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT;${to}`);
  },
}));

const turnOn = { enabled: true, reason: 'Pilot recruiters asked for it' };

beforeEach(() => {
  vi.clearAllMocks();
  fake.role = 'admin';
  // The module's rule: only an admin holds `workspace.settings`.
  fake.authorize.mockImplementation(async (c: WorkspaceContext, action: string) => {
    if (action === 'workspace.settings' && c.role !== 'admin') throw new ForbiddenError();
  });
  fake.setConnector.mockResolvedValue({ connectorEnabled: true });
});

describe('setConnector', () => {
  it('an admin turns it on with a reason, authorised as a settings change', async () => {
    expect(await setConnector(turnOn)).toBe(true);
    expect(fake.authorize).toHaveBeenCalledWith(ctx(), 'workspace.settings', undefined);
    expect(fake.setConnector).toHaveBeenCalledWith(ctx(), turnOn);
  });

  // SAFETY: mutation check: declared the action as workspaceAction('member.self', ...) -> every row failed (it ran)
  it.each(['recruiter', 'hiring_owner', 'interviewer'] as const)(
    'Scenario Outline: a %s calling "Turn on" directly is refused with 403 and nothing changes',
    async (role) => {
      fake.role = role;
      await expect(setConnector(turnOn)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
      expect(fake.setConnector).not.toHaveBeenCalled();
    },
  );

  it('a change with no reason is refused before anything runs', async () => {
    await expect(setConnector({ enabled: true, reason: ' ' })).rejects.toThrow();
    expect(fake.setConnector).not.toHaveBeenCalled();
  });
});
