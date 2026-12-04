import { createHash } from 'node:crypto';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { IntakeError } from '../domain/application.ts';
import { UPLOAD_LINK_TTL_MS, uploadLinkUseCases, type UploadLinkStore } from './uploadLinks.ts';

// AIV-P1-231: issuing and matching a CV upload link. Single use under concurrent confirms, the user binding and RLS run
// on PostgreSQL in tests/integration/src/mcp-upload-link.test.ts.

const WORKSPACE = '0190d4a2-0000-7000-8000-00000000c231';
const JOB = '0190d4a2-0000-7000-9000-000000002311';
const NOW = new Date('2026-12-04T09:00:00Z');
const ctx = { userId: 'u1', workspaceId: WORKSPACE, role: 'recruiter', status: 'active', tx: {} } as WorkspaceContext;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function setUp(role = 'recruiter') {
  const store = { insert: vi.fn(), findOpen: vi.fn(async () => JOB), use: vi.fn(async () => JOB) };
  const links = uploadLinkUseCases({
    storeFor: () => store as UploadLinkStore,
    authorize: async (_ctx, action) => {
      if (action === 'candidate.create' && role !== 'admin' && role !== 'recruiter') throw new ForbiddenError();
    },
    jobResource: async (_ctx, jobId) => (jobId === JOB ? { jobId, clientId: null } : null),
    newId: () => 'link-1',
    now: () => NOW,
  });
  return { store, links };
}

describe('issueUploadLink', () => {
  it("stores only the token's hash, bound to the member, workspace and job, for 30 minutes on the injected clock", async () => {
    const { store, links } = setUp();
    const { token, expiresAt } = await links.issueUploadLink(ctx, JOB);
    // 32 random bytes: no workspace, job, name or email in it.
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(expiresAt).toEqual(new Date(NOW.getTime() + 30 * 60_000));
    expect(UPLOAD_LINK_TTL_MS).toBe(1_800_000);
    expect(store.insert).toHaveBeenCalledWith({
      id: 'link-1',
      workspaceId: WORKSPACE,
      userId: 'u1',
      jobId: JOB,
      tokenHash: sha256(token),
      expiresAt,
    });
    expect(JSON.stringify(store.insert.mock.calls)).not.toContain(token);
  });

  it('gives every link its own token', async () => {
    const { links } = setUp();
    expect((await links.issueUploadLink(ctx, JOB)).token).not.toBe((await links.issueUploadLink(ctx, JOB)).token);
  });

  it('refuses a hiring owner before reading the job, and a job not visible with job_not_found', async () => {
    await expect(setUp('hiring_owner').links.issueUploadLink(ctx, JOB)).rejects.toThrow(ForbiddenError);
    await expect(setUp().links.issueUploadLink(ctx, '0190d4a2-0000-7000-9000-0000000023ff')).rejects.toThrow(
      new IntakeError('job_not_found'),
    );
  });
});

describe('openUploadLink and useUploadLink', () => {
  it("match the context's member, the token's hash and the clock's now", async () => {
    const { store, links } = setUp();
    const token = 'synthetic_upload_token';
    await expect(links.openUploadLink(ctx, token)).resolves.toBe(JOB);
    await expect(links.useUploadLink(ctx, token)).resolves.toBe(JOB);
    const match = { userId: 'u1', tokenHash: sha256(token), at: NOW };
    expect(store.findOpen).toHaveBeenCalledWith(WORKSPACE, match);
    expect(store.use).toHaveBeenCalledWith(WORKSPACE, match);
  });

  // SAFETY: mutation check: dropped the authorize call from openUploadLink -> this test failed (the job came back)
  it('a member whose role no longer adds candidates reads their link as gone', async () => {
    const { store, links } = setUp('hiring_owner');
    await expect(links.openUploadLink(ctx, 'synthetic_upload_token')).resolves.toBeNull();
    expect(store.findOpen).not.toHaveBeenCalled();
  });
});
