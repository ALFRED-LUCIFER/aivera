import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initialInviteState, initialManageState } from '../domain/members.ts';
import { inviteMember, manageMember } from './memberActions.ts';

// AIV-P2-060: removing a member also takes them off the jobs they own, in the removal's transaction and before it, so
// no scoring guide email reaches them. The database side is tests/integration/src/workspaces.test.ts. Synthetic cast.

const HEAD = '0190d4a2-0000-7000-8000-0000000052bb'; // Head of Engineering, hiring owner of Senior AI Engineer
const calls: string[] = [];
const ctx = { userId: 'admin', workspaceId: 'w1', role: 'admin', status: 'active', tx: {} };
const jobs = {
  listJobs: vi.fn(async () => [
    { id: 'sae', hiringOwnerUserId: HEAD },
    { id: 'spd', hiringOwnerUserId: 'design-director' },
    { id: 'pm', hiringOwnerUserId: null },
  ]),
  changeHiringOwner: vi.fn(async (_ctx: unknown, jobId: string, owner: string | null) => {
    calls.push(`owner ${jobId} ${owner}`);
  }),
};
const workspaces = {
  authorize: vi.fn(async (_ctx: unknown, action: string) => {
    calls.push(`authorize ${action}`);
  }),
  removeMember: vi.fn(async (_ctx: unknown, userId: string) => {
    calls.push(`remove ${userId}`);
  }),
  inviteMember: vi.fn(async (_ctx: unknown, _input: unknown, alongside?: unknown) => {
    calls.push(`invite ${alongside ? 'with email' : 'link only'}`);
    return { invitation: { expiresAt: EXPIRES }, token: TOKEN };
  }),
  reissueInvitationLink: vi.fn(async (_ctx: unknown, invitationId: string) => {
    calls.push(`reissue ${invitationId}`);
    return { invitation: { email: 'hassan@example.com', expiresAt: EXPIRES }, token: TOKEN };
  }),
};
const EXPIRES = new Date('2026-12-07T09:00:00Z');
const TOKEN = '0190d4a2-0000-7000-8000-000000000001.secret+token';
let outbound = false;

vi.mock('@/server/jobs', () => ({ getJobs: () => jobs }));
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => workspaces,
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
}));
vi.mock('@/server/notifications', () => ({
  getNotifications: () => null,
  outboundOn: () => outbound,
  senderFor: async () => null,
}));
const oauth = {
  revokeGrantsOf: vi.fn(async (_userId: string, _within: unknown) => {
    calls.push('revoke grants');
    return ['grant-claude', 'grant-chatgpt'];
  }),
};
const audit = { record: vi.fn(async (_ctx: unknown, _entry: unknown) => void calls.push('audit')) };
vi.mock('@/server/oauth', () => ({ getOAuth: () => oauth }));
vi.mock('@/server/operator', () => ({ getAudit: () => audit }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
const logged: unknown[] = [];
vi.mock('@credalent/observability', () => ({ log: { error: (...args: unknown[]) => logged.push(args) } }));

const remove = (userId: string) => {
  const form = new FormData();
  form.set('intent', 'remove');
  form.set('userId', userId);
  return manageMember(initialManageState, form);
};

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  logged.length = 0;
});

describe('Scenario: A removed hiring owner is not emailed', () => {
  // SAFETY: mutation check: dropped the changeHiringOwner loop from removeMember -> this test failed
  it('only an admin goes on; the jobs he owns lose their hiring owner before he is removed, and no other job changes', async () => {
    expect(await remove(HEAD)).toEqual({ error: null, done: 1, link: null });
    expect(calls).toEqual([
      'authorize member.invite',
      'owner sae null',
      'revoke grants',
      'audit',
      'audit',
      `remove ${HEAD}`,
    ]);
  });
});

describe('Scenario: Removing a member cuts their connections', () => {
  // SAFETY: mutation check: dropped the revokeGrantsOf loop from removeMember -> this test failed
  it('revokes every grant of his in the removal transaction, each audited with the reason membership_ended', async () => {
    expect(await remove(HEAD)).toEqual({ error: null, done: 1, link: null });
    expect(oauth.revokeGrantsOf).toHaveBeenCalledWith(HEAD, ctx);
    for (const grantId of ['grant-claude', 'grant-chatgpt'])
      expect(audit.record).toHaveBeenCalledWith(
        { tx: ctx.tx, workspaceId: 'w1', actor: { type: 'user', id: 'admin' } },
        {
          action: 'connector.grant_revoked',
          subject: { type: 'member', id: HEAD },
          note: 'membership_ended',
          after: { grantId },
        },
      );
  });
});

const invite = () => {
  const form = new FormData();
  form.set('email', 'hassan@example.com');
  form.set('role', 'hiring_owner');
  form.set('title', 'Head of Engineering');
  form.append('jobIds', 'aaaaaaaa-0000-4000-8000-000000000001');
  return inviteMember(initialInviteState, form);
};

// AIV-P1-205: with outbound email off the invitation is made with no email alongside and its link returned once.
describe('Scenario: Creating an invitation shows a single-use link once', () => {
  const job = { id: 'aaaaaaaa-0000-4000-8000-000000000001', hiringOwnerUserId: null };

  it('outbound off: nothing is emailed and the link carries the token only', async () => {
    outbound = false;
    jobs.listJobs.mockResolvedValueOnce([job]);
    const state = await invite();
    expect(calls).toEqual(['invite link only']);
    expect(state.invited).toEqual({
      email: 'hassan@example.com',
      expiresAt: EXPIRES.toISOString(),
      path: `/invite?${new URLSearchParams({ token: TOKEN })}`,
    });
    expect(state.invited?.path).not.toContain('hassan');
  });

  it('outbound on: the email is queued alongside and no link is shown', async () => {
    outbound = true;
    jobs.listJobs.mockResolvedValueOnce([job]);
    const state = await invite();
    expect(calls).toEqual(['invite with email']);
    expect(state.invited?.path).toBeNull();
  });

  it('"Make a new link" returns the new link once', async () => {
    const form = new FormData();
    form.set('intent', 'reissue');
    form.set('invitationId', HEAD);
    const state = await manageMember(initialManageState, form);
    expect(calls).toEqual([`reissue ${HEAD}`]);
    expect(state).toMatchObject({ error: null, done: 1, link: { email: 'hassan@example.com' } });
    expect(state.link?.path.startsWith('/invite?token=')).toBe(true);
  });
});

describe("Scenario: The invitee's email and the token stay out of logs", () => {
  // SAFETY: mutation check: logged error.message in logFailure -> this test failed (the email and token were logged)
  it('a failed invite or new link logs neither, even when the error repeats them', async () => {
    outbound = false;
    jobs.listJobs.mockResolvedValueOnce([{ id: 'aaaaaaaa-0000-4000-8000-000000000001', hiringOwnerUserId: null }]);
    workspaces.inviteMember.mockRejectedValueOnce(new Error(`duplicate hassan@example.com ${TOKEN}`));
    expect((await invite()).error).toBe('failed');
    workspaces.reissueInvitationLink.mockRejectedValueOnce(new Error(`no row for hassan@example.com ${TOKEN}`));
    const form = new FormData();
    form.set('intent', 'reissue');
    form.set('invitationId', HEAD);
    expect((await manageMember(initialManageState, form)).error).toBe('failed');
    expect(logged).toHaveLength(2);
    const text = JSON.stringify(logged);
    expect(text).not.toContain('hassan@example.com');
    expect(text).not.toContain(TOKEN.split('.')[1]);
  });
});
