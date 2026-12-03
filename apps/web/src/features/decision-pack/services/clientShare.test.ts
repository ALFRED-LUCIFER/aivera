import { PackError } from '@credalent/decisions';
import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revokeClientLink, shareWithClient } from './clientShare.ts';

// AIV-P2-013: "Send link" and "Revoke link". Decisions and the preview are replaced; their checks are proven against
// PostgreSQL in tests/integration/src/client-share.test.ts. Synthetic cast and ids only.
const id = (n: number) => `0190d4a2-0000-7000-8000-${String(n).padStart(12, '0')}`;
const [JOB, PACK, SHARE] = [id(1), id(2), id(3)];
const EXPIRES = new Date('2026-12-01T08:00:00.000Z');
const TOKEN = 'A'.repeat(43);
const preview = {
  workspace: 'Demo Hiring Co',
  name: 'Round 2 shortlist: Senior AI Engineer',
  job: 'Senior AI Engineer',
  preparedFor: 'Hassan Barakat',
  members: [{ candidateId: id(20) }, { candidateId: id(21) }],
  competencies: [{}, {}, {}],
};
const fake = vi.hoisted(() => ({
  sharePack: vi.fn(),
  revokeShare: vi.fn(),
  queueEmail: vi.fn(),
  outbound: true,
  preview: vi.fn(),
}));
vi.mock('@/server/decisions', () => ({
  getDecisions: () => ({ sharePack: fake.sharePack, revokeShare: fake.revokeShare }),
}));
vi.mock('@/server/workspace', () => ({
  inActiveWorkspace: async (fn: (ctx: object) => unknown) => ({ value: await fn({ tx: 'tx', workspaceId: 'w1' }) }),
  getWorkspaces: () => ({ getBranding: async () => ({ accent: 'teal' }) }),
}));
vi.mock('@/server/notifications', () => ({
  getNotifications: () =>
    fake.outbound ? { notifications: { queueEmail: fake.queueEmail }, origin: 'https://credalent.example' } : null,
  senderFor: async () => ({ name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo' }),
}));
vi.mock('@/server/env', () => ({ env: () => ({ AUTH_URL: 'https://credalent.example' }) }));
vi.mock('./loadPack.ts', () => ({ previewIn: fake.preview }));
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

const input = { jobId: JOB, packId: PACK, clientName: 'CPO, Payments', clientEmail: 'cpo.payments@example.com' };

beforeEach(() => {
  vi.clearAllMocks();
  fake.outbound = true;
  fake.preview.mockResolvedValue(preview);
  fake.sharePack.mockImplementation(async (_ctx, _input, alongside) => {
    await alongside?.({ id: SHARE, expiresAt: EXPIRES }, TOKEN);
    return { shareId: SHARE, token: TOKEN, expiresAt: EXPIRES };
  });
});

describe('shareWithClient', () => {
  it('Scenario: Send the link: shares the preview prepared for the client, and queues one email with the link', async () => {
    expect(await shareWithClient(input)).toEqual({ status: 'sent' });
    expect(fake.sharePack).toHaveBeenCalledWith(
      expect.anything(),
      {
        packId: PACK,
        clientName: 'CPO, Payments',
        clientEmail: 'cpo.payments@example.com',
        view: { ...preview, preparedFor: 'CPO, Payments', accent: 'teal' },
      },
      expect.any(Function),
    );
    expect(fake.queueEmail).toHaveBeenCalledTimes(1);
    expect(fake.queueEmail).toHaveBeenCalledWith(
      { tx: 'tx', workspaceId: 'w1' },
      expect.objectContaining({
        template: 'pack-shared',
        to: 'cpo.payments@example.com',
        causedBy: SHARE,
        data: {
          jobTitle: 'Senior AI Engineer',
          count: 2,
          competencies: 3,
          expiresAt: EXPIRES,
          link: `https://credalent.example/share/${TOKEN}`,
        },
      }),
    );
  });

  it('with sending off here, queues nothing and returns the link once to copy', async () => {
    fake.outbound = false;
    expect(await shareWithClient(input)).toEqual({
      status: 'linked',
      url: `https://credalent.example/share/${TOKEN}`,
    });
    expect(fake.queueEmail).not.toHaveBeenCalled();
  });

  it('refuses a malformed input, and says so when the pack quotes a contact detail', async () => {
    expect(await shareWithClient({ ...input, clientEmail: 'not an email' })).toEqual({
      status: 'error',
      error: 'invalid',
    });
    fake.sharePack.mockRejectedValue(new PackError('raw_data_in_view'));
    expect(await shareWithClient(input)).toEqual({ status: 'error', error: 'rawData' });
  });

  it('a recruiter the job is not granted to gets the 403 page; another job pack is not found', async () => {
    fake.sharePack.mockRejectedValue(new ForbiddenError());
    await expect(shareWithClient(input)).rejects.toThrow('403');
    fake.preview.mockResolvedValue('notFound');
    await expect(shareWithClient(input)).rejects.toThrow('404');
  });
});

describe('revokeClientLink', () => {
  it('revokes through the decisions module; an unknown link is not found', async () => {
    expect(await revokeClientLink({ jobId: JOB, packId: PACK, shareId: SHARE })).toBe(true);
    expect(fake.revokeShare).toHaveBeenCalledWith(expect.anything(), SHARE);
    fake.revokeShare.mockRejectedValue(new PackError('share_not_found'));
    await expect(revokeClientLink({ jobId: JOB, packId: PACK, shareId: SHARE })).rejects.toThrow('404');
  });
});
