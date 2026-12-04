import { ForbiddenError } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCvUploadLink } from './uploads.ts';

// AIV-P1-231: get_cv_upload_link through the real `mcpTool` guard, with the workspaces, jobs and intake modules as
// stand-ins; the link's own rules run in modules/intake and on PostgreSQL. Synthetic cast (personas.md).
const AYESHA = '0190d4a2-0000-7000-8000-00000000e231';
const MERIDIAN = '0190d4a2-0000-7000-8000-00000000c231';
const JOB = '0190d4a2-0000-7000-9000-000000002311';
const TOKEN = `${MERIDIAN}.synthetic_upload_token_000000000000000000000`;
const ctx = { userId: AYESHA, workspaceId: MERIDIAN, role: 'admin' as string };
const caller = { userId: AYESHA, grantId: 'grant-1', workspaceChosen: false, client: 'Claude' as const };

const authorize = vi.hoisted(() => vi.fn());
const issueUploadLink = vi.hoisted(() => vi.fn());
vi.mock('@/server/workspace', () => ({
  getWorkspaces: () => ({
    activeWorkspace: async () => '0190d4a2-0000-7000-8000-00000000c231',
    listMyWorkspaces: async () => [{ id: '0190d4a2-0000-7000-8000-00000000c231', name: 'Meridian', status: 'active' }],
    withWorkspace: (_s: unknown, _id: string, fn: (c: object) => unknown) => fn(ctx),
    authorize,
    getSettings: async () => ({ connectorEnabled: true }),
  }),
}));
vi.mock('@/server/jobs', () => ({
  getJobs: () => ({
    getJob: async (_ctx: unknown, id: string) =>
      id === '0190d4a2-0000-7000-9000-000000002311' ? { id, title: 'Platform Engineer', clientId: null } : null,
  }),
}));
vi.mock('@/server/intake', () => ({ getIntake: () => ({ issueUploadLink }) }));
vi.mock('@/server/oauth', () => ({ oauthServer: () => ({ issuer: 'https://app.credalent.example' }) }));
vi.mock('@/server/env', () => ({ env: () => ({}) }));

const text = (result: { content: unknown[] }) => (result.content[0] as { text: string }).text;

beforeEach(() => {
  vi.clearAllMocks();
  ctx.role = 'admin';
  authorize.mockImplementation(async (c: { role: string }, action: string) => {
    if (action === 'file.upload' && c.role !== 'admin' && c.role !== 'recruiter') throw new ForbiddenError();
  });
  issueUploadLink.mockResolvedValue({ token: TOKEN, expiresAt: new Date('2026-12-04T09:30:00Z') });
});

describe('Scenario: The tool returns a one-time link', () => {
  it('returns the upload page link and "It works once, for you, for 30 minutes."', async () => {
    const result = await getCvUploadLink.call(caller, { jobId: JOB });
    const link = `https://app.credalent.example/app/upload/${TOKEN}`;
    expect(text(result)).toBe(
      `Open this link to add CVs to Platform Engineer. It works once, for you, for 30 minutes.\n${link}`,
    );
    expect(result.structuredContent).toEqual({ link, expiresAt: '2026-12-04T09:30:00.000Z', summary: text(result) });
    // Issued for the stored job, authorised on it.
    expect(issueUploadLink).toHaveBeenCalledWith(expect.anything(), JOB);
    expect(authorize).toHaveBeenCalledWith(expect.anything(), 'file.upload', { jobId: JOB, clientId: null });
  });

  it('the URL carries no name, email or job title', async () => {
    const { link } = (await getCvUploadLink.call(caller, { jobId: JOB })).structuredContent as { link: string };
    expect(new URL(link).pathname).toBe(`/app/upload/${TOKEN}`);
    expect(link).not.toMatch(/Platform|Engineer|@|Ayesha/i);
  });
});

describe('Scenario: A hiring owner cannot get a link', () => {
  // SAFETY: mutation check: authorised 'job.view' instead of 'file.upload' -> this test failed (link issued)
  it('returns the access refusal and issues nothing', async () => {
    ctx.role = 'hiring_owner';
    const result = await getCvUploadLink.call(caller, { jobId: JOB });
    expect(text(result)).toBe('You do not have access to this. Ask your workspace admin.');
    expect(issueUploadLink).not.toHaveBeenCalled();
  });
});
