import { IntakeError } from '@credalent/intake';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { addApplicants, addApplicantsByLink, checkCvs } from './addApplicants.ts';

// AIV-P1-019: the action's own gate, with the workspace context, files and intake faked. Synthetic opaque ids only.
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const F1 = '0190d4a2-0000-7000-8000-0000000000f1';
const SHA = 'a'.repeat(64);
const ctx = { userId: 'u1', workspaceId: W1, role: 'interviewer', status: 'active', tx: {} } as WorkspaceContext;

const fake = vi.hoisted(() => ({
  authorize: vi.fn(),
  findCleanUpload: vi.fn(),
  receiveBatch: vi.fn(),
  checkBatch: vi.fn(),
  useUploadLink: vi.fn(),
  // How each workspace transaction ended: a thrown handler rolls back.
  ended: [] as ('committed' | 'rolled back')[],
}));
vi.mock('@credalent/observability', () => ({
  annotateSpan: vi.fn(),
  log: { warn: vi.fn() },
  withSpan: (_: string, fn: () => unknown) => fn(),
}));
vi.mock('@/server/auth', () => ({ getSessionUserId: async () => 'u1', getIdentity: () => ({}) }));
vi.mock('@/server/db', () => ({ getDb: () => ({}) }));
vi.mock('@credalent/audit/composition', () => ({ createAudit: () => ({}) }));
vi.mock('@credalent/workspaces/composition', () => ({
  createWorkspaces: () => ({
    activeWorkspace: async () => W1,
    withWorkspace: async (_s: unknown, _w: string, fn: (c: WorkspaceContext) => unknown) => {
      try {
        const result = await fn(ctx);
        fake.ended.push('committed');
        return result;
      } catch (error) {
        fake.ended.push('rolled back');
        throw error;
      }
    },
    authorize: fake.authorize,
    getWorkspace: async () => ({ synthetic: true }),
  }),
}));
vi.mock('@/server/files', () => ({ getFiles: () => ({ files: { findCleanUpload: fake.findCleanUpload } }) }));
vi.mock('@/server/intake', () => ({
  getIntake: () => ({
    receiveBatch: fake.receiveBatch,
    checkBatch: fake.checkBatch,
    useUploadLink: fake.useUploadLink,
  }),
}));
vi.mock('next/navigation', () => ({
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
  redirect: (to: string) => {
    throw new Error(`NEXT_REDIRECT;${to}`);
  },
}));

const BATCH = '0190d4a2-0000-7000-8000-0000000000b1';
const input = {
  jobId: JOB,
  rightToProcessConfirmed: true as const,
  source: 'linkedin' as const,
  fileIds: [F1],
  batchId: BATCH,
};

beforeEach(() => {
  vi.resetAllMocks();
  fake.ended.length = 0;
  fake.authorize.mockResolvedValue(undefined);
  fake.findCleanUpload.mockResolvedValue({ purpose: 'cv', sha256: SHA });
  fake.receiveBatch.mockResolvedValue({
    batchId: 'b1',
    applications: [{ applicationId: 'a1', personId: 'p1', sourceId: 's1', created: true }],
  });
});

describe('addApplicants', () => {
  it('files a clean CV as a synthetic unnamed applicant in a synthetic workspace', async () => {
    expect(await addApplicants(input)).toEqual({ ok: true, applications: [{ applicationId: 'a1', created: true }] });
    expect(fake.authorize).toHaveBeenCalledWith(ctx, 'candidate.create', undefined);
    expect(fake.receiveBatch).toHaveBeenCalledWith(ctx, {
      jobId: JOB,
      rightToProcessConfirmed: true,
      wordingKey: 'import.rightToProcess.v1',
      batchId: BATCH,
      arrivals: [
        {
          person: { displayName: 'Unnamed applicant', synthetic: true, identifiers: [{ type: 'cv_hash', value: SHA }] },
          source: 'linkedin',
          fileIds: [F1],
        },
      ],
    });
  });

  // SAFETY: mutation check: wrapped the handler in inActiveWorkspace instead of workspaceAction('candidate.create') (no authorize) -> this test failed (resolved, and the file was read)
  it('Scenario: Only recruiters upload: an interviewer gets 403 before any file is read', async () => {
    fake.authorize.mockRejectedValue(new ForbiddenError());
    await expect(addApplicants(input)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(fake.findCleanUpload).not.toHaveBeenCalled();
    expect(fake.receiveBatch).not.toHaveBeenCalled();
  });

  // AIV-P1-102, Scenario: A recruiter without access to the job. candidate.create is a workspace permission that hiring
  // owners never hold, so no job grant reaches it. SAFETY: mutation check: commented out workspaceAction's authorize call (apps/web/src/server/workspace.ts) -> both cases failed (files were read)
  it.each([
    ['confirm', () => addApplicants(input)],
    ['check', () => checkCvs({ jobId: JOB, fileIds: [F1] })],
  ])('a hiring owner calling %s gets 403, and nothing is read or added', async (_, call) => {
    fake.authorize.mockRejectedValue(new ForbiddenError());
    await expect(call()).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(fake.findCleanUpload).not.toHaveBeenCalled();
    expect(fake.receiveBatch).not.toHaveBeenCalled();
    expect(fake.checkBatch).not.toHaveBeenCalled();
  });

  it('a second confirm of the same save is "alreadyAdded"', async () => {
    fake.receiveBatch.mockRejectedValue(new IntakeError('batch_already_added'));
    expect(await addApplicants(input)).toEqual({ ok: false, error: 'alreadyAdded' });
  });

  it('the check answers per file, keyed by the person, and adds nobody', async () => {
    fake.checkBatch.mockResolvedValue([
      { personId: 'p1', displayName: 'Anna Schmidt', onJob: false, alsoIn: [], submitted: null },
    ]);
    expect(await checkCvs({ jobId: JOB, fileIds: [F1] })).toEqual({
      ok: true,
      checks: [{ fileId: F1, key: 'p1', known: true, name: 'Anna Schmidt', onJob: false, alsoIn: [], submitted: null }],
    });
    expect(fake.checkBatch).toHaveBeenCalledWith(ctx, { jobId: JOB, cvHashes: [SHA] });
    expect(fake.receiveBatch).not.toHaveBeenCalled();
  });

  // Scenario: No candidate data outside the database: a refused check logs its code only, never a file or a name.
  it('a refused check is "failed" and logs the code alone', async () => {
    const { log } = await import('@credalent/observability');
    fake.checkBatch.mockRejectedValue(new IntakeError('batch_too_large'));
    expect(await checkCvs({ jobId: JOB, fileIds: [F1] })).toEqual({ ok: false, error: 'failed' });
    expect(log.warn).toHaveBeenCalledWith({ area: 'intake', 'error.code': 'batch_too_large' }, 'check refused');
  });

  it('a job outside the workspace is "jobNotFound"', async () => {
    fake.receiveBatch.mockRejectedValue(new IntakeError('job_not_found'));
    expect(await addApplicants(input)).toEqual({ ok: false, error: 'jobNotFound' });
  });

  // SAFETY: mutation check: mapped every IntakeError other than confirmation_required back to jobNotFound -> this test failed
  it('any other intake refusal is the generic "failed", not "jobNotFound"', async () => {
    fake.receiveBatch.mockRejectedValue(new IntakeError('invalid_wording'));
    expect(await addApplicants(input)).toEqual({ ok: false, error: 'failed' });
  });

  // AIV-P1-104. SAFETY: mutation check: removed the rightToProcessConfirmed literal from addApplicantsSchema -> this test failed (the batch was filed)
  it('Scenario: The server refuses a batch without the confirmation: the message, nothing read or filed', async () => {
    const { rightToProcessConfirmed: _, ...unconfirmed } = input;
    expect(await addApplicants(unconfirmed as never)).toEqual({ ok: false, error: 'confirmationRequired' });
    expect(await addApplicants({ ...input, rightToProcessConfirmed: false as never })).toEqual({
      ok: false,
      error: 'confirmationRequired',
    });
    expect(fake.findCleanUpload).not.toHaveBeenCalled();
    expect(fake.receiveBatch).not.toHaveBeenCalled();
  });

  it('Scenario: The server holds the limit: 201 file ids are refused by input validation, nothing read (AIV-P1-111)', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => `0190d4a2-0000-7000-8000-${String(i).padStart(12, '0')}`);
    await expect(addApplicants({ ...input, fileIds: ids })).rejects.toMatchObject({ name: 'ZodError' });
    expect(fake.authorize).not.toHaveBeenCalled();
    expect(fake.findCleanUpload).not.toHaveBeenCalled();
  });

  it('refuses input that is not a job, a source and file ids, before authorising', async () => {
    await expect(addApplicants({ ...input, fileIds: ['cv.pdf'] })).rejects.toMatchObject({ name: 'ZodError' });
    expect(fake.authorize).not.toHaveBeenCalled();
  });
});

// AIV-P1-231: the CV upload link's save. The link's single use under concurrent confirms, its user binding and RLS run
// on PostgreSQL in tests/integration/src/mcp-upload-link.test.ts.
describe('addApplicantsByLink', () => {
  const LINK_JOB = '0190d4a2-0000-7000-9000-000000002311';
  const byLink = {
    token: `${W1}.synthetic_upload_token`,
    rightToProcessConfirmed: true as const,
    source: 'linkedin' as const,
    fileIds: [F1],
    batchId: BATCH,
  };

  // SAFETY: mutation check: let the schema take an optional jobId (.partial for .omit) -> this test failed (accepted)
  it("files the batch for the link's stored job, never one from the request", async () => {
    fake.useUploadLink.mockResolvedValue(LINK_JOB);
    expect(await addApplicantsByLink(byLink)).toMatchObject({ ok: true });
    expect(fake.useUploadLink).toHaveBeenCalledWith(ctx, byLink.token);
    expect(fake.receiveBatch).toHaveBeenCalledWith(ctx, expect.objectContaining({ jobId: LINK_JOB }));
    expect(fake.ended).toEqual(['committed']);
    // A job id in the request is refused by the schema, before anything is read.
    fake.useUploadLink.mockClear();
    await expect(addApplicantsByLink({ ...byLink, jobId: JOB } as typeof byLink)).rejects.toMatchObject({
      name: 'ZodError',
    });
    expect(fake.useUploadLink).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: dropped the `if (!jobId)` refusal -> this test failed (batch filed)
  it("refuses an expired, used or other member's link and files nothing", async () => {
    fake.useUploadLink.mockResolvedValue(null);
    expect(await addApplicantsByLink(byLink)).toEqual({ ok: false, error: 'linkExpired' });
    expect(fake.receiveBatch).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: returned the refusal instead of throwing Refused -> this test failed (committed)
  it('rolls a refused batch back, so the link stays unused for the next try', async () => {
    fake.useUploadLink.mockResolvedValue(LINK_JOB);
    fake.findCleanUpload.mockResolvedValue(null);
    expect(await addApplicantsByLink(byLink)).toEqual({ ok: false, error: 'notAccepted' });
    expect(fake.receiveBatch).not.toHaveBeenCalled();
    expect(fake.ended).toEqual(['rolled back']);
  });

  it('gives an interviewer the 403 page before the link is looked at', async () => {
    fake.authorize.mockRejectedValue(new ForbiddenError());
    await expect(addApplicantsByLink(byLink)).rejects.toThrow('NEXT_HTTP_ERROR_FALLBACK;403');
    expect(fake.useUploadLink).not.toHaveBeenCalled();
  });
});
