import type { Purpose } from '@credalent/files';
import type { ReceiveBatchInput } from '@credalent/intake';
import type { WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it, vi } from 'vitest';
import { checkCleanCvs, linkCleanCvs } from './linkCleanCvs.ts';

// AIV-P1-019: the files module's record decides what is linked. Synthetic opaque ids only.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const ids = ['f1', 'f2', 'f3'].map((n) => `0190d4a2-0000-7000-8000-0000000000${n}`);
const hash = (n: number) => n.toString(16).padStart(64, '0');
const ctx = {} as WorkspaceContext;
const BATCH = '0190d4a2-0000-7000-8000-0000000000b1';
const person = { displayName: 'Unnamed applicant', synthetic: true };

function ports(clean: Record<string, { purpose: Purpose; sha256: string } | null>) {
  const files = { findCleanUpload: vi.fn(async (_: WorkspaceContext, id: string) => clean[id] ?? null) };
  const intake = {
    checkBatch: vi.fn(async (_: WorkspaceContext, input: { cvHashes: string[] }) =>
      input.cvHashes.map((h) => ({
        personId: h === hash(0) ? 'p0' : null,
        displayName: null,
        onJob: false,
        alsoIn: [],
        submitted: null,
      })),
    ),
    receiveBatch: vi.fn(async (_: WorkspaceContext, input: ReceiveBatchInput) => ({
      batchId: 'b',
      applications: input.arrivals.map((a) => ({
        applicationId: `app-${a.person.identifiers[0]?.value}`,
        personId: 'p',
        sourceId: 's',
        created: true,
      })),
    })),
  };
  return { files, intake };
}

describe('linkCleanCvs', () => {
  it('Scenario: Manual upload with a source: 3 clean CVs from LinkedIn are 3 CV-only applicants', async () => {
    const p = ports(Object.fromEntries(ids.map((id, i) => [id, { purpose: 'cv', sha256: hash(i) }])));
    const result = await linkCleanCvs(
      p,
      ctx,
      { jobId: JOB, rightToProcessConfirmed: true, source: 'linkedin', fileIds: ids, batchId: BATCH },
      person,
    );
    expect(result).toMatchObject({ ok: true, applications: [{ created: true }, { created: true }, { created: true }] });
    // Scenario: Each save of Add applicants is its own batch: one call for the three, under the wording key.
    expect(p.intake.receiveBatch).toHaveBeenCalledOnce();
    expect(p.intake.receiveBatch).toHaveBeenCalledWith(ctx, {
      jobId: JOB,
      rightToProcessConfirmed: true,
      wordingKey: 'import.rightToProcess.v1',
      batchId: BATCH,
      arrivals: [0, 1, 2].map((i) => ({
        person: {
          displayName: 'Unnamed applicant',
          synthetic: true,
          identifiers: [{ type: 'cv_hash', value: hash(i) }],
        },
        source: 'linkedin',
        fileIds: [ids[i]],
      })),
    });
  });

  // SAFETY: mutation check: linked each file without waiting for findCleanUpload's answer (`clean?.purpose !== 'cv'` check removed) -> this test failed (receiveBatch called)
  it.each([
    ['pending, infected or rejected (not clean)', null],
    ['clean but not a CV', { purpose: 'evidence' as const, sha256: hash(9) }],
  ])('a file that is %s links nothing, not even the clean ones before it', async (_, refused) => {
    const p = ports({ [ids[0] ?? '']: { purpose: 'cv', sha256: hash(0) }, [ids[1] ?? '']: refused });
    const result = await linkCleanCvs(
      p,
      ctx,
      { jobId: JOB, rightToProcessConfirmed: true, source: 'email', fileIds: ids.slice(0, 2), batchId: BATCH },
      person,
    );
    expect(result).toEqual({ ok: false, error: 'notAccepted' });
    expect(p.intake.receiveBatch).not.toHaveBeenCalled();
  });

  // AIV-P1-111. SAFETY: mutation check: removed the `clean?.purpose !== 'cv'` check -> this test failed (receiveBatch called with 200)
  it('a 200-CV save with one evidence file among the CVs links nothing', async () => {
    const many = Array.from({ length: 200 }, (_, i) => `0190d4a2-0000-7000-8000-${String(i).padStart(12, '0')}`);
    const p = ports(
      Object.fromEntries(many.map((id, i) => [id, { purpose: i === 150 ? 'evidence' : 'cv', sha256: hash(i) }])),
    );
    const input = {
      jobId: JOB,
      rightToProcessConfirmed: true as const,
      source: 'email' as const,
      fileIds: many,
      batchId: BATCH,
    };
    expect(await linkCleanCvs(p, ctx, input, person)).toEqual({ ok: false, error: 'notAccepted' });
    expect(p.intake.receiveBatch).not.toHaveBeenCalled();
  });
});

// AIV-P1-102: the check re-reads every file as the save does.
describe('checkCleanCvs', () => {
  it('keys each clean CV by its person, or by its hash for someone new', async () => {
    const p = ports(Object.fromEntries(ids.map((id, i) => [id, { purpose: 'cv', sha256: hash(i) }])));
    const result = await checkCleanCvs(p, ctx, { jobId: JOB, fileIds: ids.slice(0, 2) });
    expect(result).toEqual({
      ok: true,
      checks: [
        { fileId: ids[0], key: 'p0', known: true, name: null, onJob: false, alsoIn: [], submitted: null },
        { fileId: ids[1], key: hash(1), known: false, name: null, onJob: false, alsoIn: [], submitted: null },
      ],
    });
  });

  // SAFETY: mutation check: removed the `clean?.purpose !== 'cv'` check -> this test failed (checkBatch called)
  it('a file that is not a clean CV checks nothing', async () => {
    const p = ports({ [ids[0] ?? '']: { purpose: 'cv', sha256: hash(0) }, [ids[1] ?? '']: null });
    expect(await checkCleanCvs(p, ctx, { jobId: JOB, fileIds: ids.slice(0, 2) })).toEqual({
      ok: false,
      error: 'notAccepted',
    });
    expect(p.intake.checkBatch).not.toHaveBeenCalled();
  });
});
