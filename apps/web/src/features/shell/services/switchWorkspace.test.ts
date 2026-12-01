import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { switchWorkspace } from './switchWorkspace.ts';

const workspaces = { switchWorkspace: vi.fn() };
const session = vi.fn<() => Promise<string | null>>();
vi.mock('@/server/auth', () => ({ getSessionUserId: () => session() }));
vi.mock('@/server/workspace', () => ({ getWorkspaces: () => workspaces }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT;${to}`);
  },
}));

const GULF = '0190d4a2-0000-7000-8000-000000000055';

beforeEach(() => {
  vi.clearAllMocks();
  session.mockResolvedValue('u1');
  workspaces.switchWorkspace.mockResolvedValue(undefined);
});

describe('switchWorkspace (server action)', () => {
  it('switches the session user, never a user from the browser, and lands on My desk', async () => {
    await expect(switchWorkspace(GULF)).rejects.toThrow('NEXT_REDIRECT;/app');
    expect(workspaces.switchWorkspace).toHaveBeenCalledWith({ userId: 'u1' }, GULF);
  });

  // SAFETY: mutation check: swallowed the module's ForbiddenError in switchWorkspace -> this test failed (it redirected to /app)
  it('Scenario: a removed membership returns 403', async () => {
    workspaces.switchWorkspace.mockRejectedValue(new ForbiddenError());
    await expect(switchWorkspace(GULF)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
  });

  it('refuses an id that is not a workspace id, and no session goes to sign-in', async () => {
    await expect(switchWorkspace('not-an-id')).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    session.mockResolvedValue(null);
    await expect(switchWorkspace(GULF)).rejects.toThrow('NEXT_REDIRECT;/sign-in');
    expect(workspaces.switchWorkspace).not.toHaveBeenCalled();
  });
});
