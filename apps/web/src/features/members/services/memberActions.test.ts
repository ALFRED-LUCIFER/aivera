import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZodType } from 'zod';
import { initialInviteState, initialManageState } from '../domain/members.ts';
import { copyInviteLinkAgain, inviteHiringOwner, inviteMember, manageMember } from './memberActions.ts';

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
  getJob: vi.fn(async (_ctx: unknown, jobId: string) => (jobId === QA ? { id: QA } : null)),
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
  inviteHiringOwner: vi.fn(async (_ctx: unknown, input: { jobId: string }, alongside?: unknown) => {
    calls.push(`invite owner ${input.jobId} ${alongside ? 'with email' : 'link only'}`);
    if (alongside) await (alongside as (sent: unknown, token: string) => Promise<void>)({}, TOKEN);
    return { invitation: { email: 'huda@example.com', expiresAt: EXPIRES }, token: TOKEN };
  }),
  reissueInvitationLink: vi.fn(async (_ctx: unknown, invitationId: string, jobId?: string) => {
    calls.push(`reissue ${invitationId}${jobId ? ` for ${jobId}` : ''}`);
    return { invitation: { email: 'hassan@example.com', expiresAt: EXPIRES }, token: TOKEN };
  }),
};
const EXPIRES = new Date('2026-12-07T09:00:00Z');
const QA = '0190d4a2-0000-7000-9000-000000001281'; // Senior QA Automation Engineer (E2E run 6 Dec)
const TOKEN = '0190d4a2-0000-7000-8000-000000000001.secret+token';
let outbound = false;

vi.mock('@/server/jobs', () => ({ getJobs: () => jobs }));
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => workspaces,
  inActiveWorkspace: async (fn: (c: typeof ctx) => Promise<unknown>) => ({ value: await fn(ctx) }),
  // As the real one: validate the input, authorise the action in the context, then run the handler.
  workspaceAction:
    <I, R>(action: string, handler: (c: typeof ctx, input: I) => Promise<R>, options: { input: ZodType<I> }) =>
    async (raw: unknown) => {
      const input = options.input.parse(raw);
      await workspaces.authorize(ctx, action);
      return handler(ctx, input);
    },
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

// AIV-P1-280: "Invite a hiring owner" from Add a job and the job header. The module's refusal of an interviewer and the
// one-job grant are tests/integration/src/workspaces.test.ts.
describe('Scenario: Invite a hiring owner for one job', () => {
  const huda = { jobId: QA, name: 'Huda Client', email: 'huda@example.com', reason: 'Signs off the hire for this job' };

  // SAFETY: mutation check: authorised member.invite instead of job.invite_owner -> this test failed (AIV-P1-280)
  it("authorises job.invite_owner, checks the job is the workspace's, and with email off returns the link once", async () => {
    outbound = false;
    expect(await inviteHiringOwner(huda)).toEqual({
      ok: true,
      link: {
        email: 'huda@example.com',
        expiresAt: EXPIRES.toISOString(),
        path: `/invite?${new URLSearchParams({ token: TOKEN })}`,
      },
    });
    expect(calls).toEqual(['authorize job.invite_owner', `invite owner ${QA} link only`]);
    expect(jobs.getJob).toHaveBeenCalledWith(ctx, QA);
  });

  it('with email on, the email is queued in the transaction: one that cannot queue invites nobody, and logs no address', async () => {
    outbound = true;
    // getNotifications() is null in this test, so queueing throws, as it does where email is not configured.
    expect(await inviteHiringOwner(huda)).toEqual({ ok: false });
    expect(calls).toEqual(['authorize job.invite_owner', `invite owner ${QA} with email`]);
    expect(logged).toHaveLength(1);
    expect(JSON.stringify(logged)).not.toContain('huda');
  });

  // SAFETY: mutation check: dropped the getJob check from inviteHiringOwner -> this test failed (another job was invited to)
  it("another workspace's job, or a malformed form, invites nobody", async () => {
    outbound = false;
    expect(await inviteHiringOwner({ ...huda, jobId: '0190d4a2-0000-7000-9000-000000009999' })).toEqual({ ok: false });
    expect(await inviteHiringOwner({ ...huda, email: 'huda' })).toEqual({ ok: false });
    expect(workspaces.inviteHiringOwner).not.toHaveBeenCalled();
  });

  it("'Copy the link again' makes a new link for this job's invitation", async () => {
    const result = await copyInviteLinkAgain({ jobId: QA, invitationId: HEAD });
    expect(calls).toEqual(['authorize job.invite_owner', `reissue ${HEAD} for ${QA}`]);
    expect(result).toMatchObject({ ok: true, link: { email: 'hassan@example.com' } });
  });
});
