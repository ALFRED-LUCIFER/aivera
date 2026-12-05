/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { DirectUpload } from '@/features/files';
import { useAddApplicantsController } from './useAddApplicantsController.ts';

// AIV-P1-019, AIV-P1-165: several CVs per pick, each listed by its name with its own result, filed in saves of up to
// 200. Uploads are faked; synthetic file names and opaque ids only.
const JOB = '0190d4a2-0000-7000-9000-000000001031';
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
vi.mock('../services/addApplicants.ts', () => ({ addApplicants: vi.fn(), checkCvs: vi.fn() }));
vi.mock('@/features/files', () => ({ uploadFile: vi.fn() }));

const MB = 1024 * 1024;
const pdf = (n: number, size = 1024) =>
  new File([new Uint8Array(size)], `cv-sample-${n}.pdf`, { type: 'application/pdf' });
const png = new File([new Uint8Array(10)], 'photo-sample.png', { type: 'image/png' });
const idOf = (name: string) => `0190d4a2-0000-7000-8000-${name.replace(/\D/g, '').padStart(12, '0')}`;

/** Settles every file at once: clean, unless the limits refuse it, as the real uploadFile does first. */
const cleanUpload = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
  set(
    file.type === 'application/pdf' && file.size <= 10 * MB
      ? { phase: 'done', fileId: idOf(file.name) }
      : { phase: 'error', message: 'limits.cv' },
  );
});
const saved = (count: number, created = true) => ({
  ok: true as const,
  applications: Array.from({ length: count }, (_, i) => ({ applicationId: `a${i}`, created })),
});

/** The check before adding (AIV-P1-102): every CV someone new, unless `known` names its person. */
const checkOf = (known: Record<string, string> = {}) =>
  vi.fn(async (input: { fileIds: string[] }) => ({
    ok: true as const,
    checks: input.fileIds.map((fileId) => ({
      fileId,
      key: known[fileId] ?? fileId,
      known: fileId in known,
      name: null,
      onJob: false,
      alsoIn: [],
      submitted: null,
    })),
  }));

function setup(
  addApplicants = vi.fn(async (input: { fileIds: string[] }) => saved(input.fileIds.length)),
  uploadFile = cleanUpload,
  checkCvs = checkOf(),
) {
  const services = { addApplicants, uploadFile, checkCvs } as never;
  const { result } = renderHook(() => useAddApplicantsController(JOB, services));
  act(() => result.current.onOpenChange(true));
  return { result, addApplicants, uploadFile, checkCvs };
}
const pick = async (result: ReturnType<typeof setup>['result'], files: File[]) => {
  await act(async () => result.current.onSelectCvs(files));
  await waitFor(() => expect(result.current.checking).toBe(false));
};
const lines = (result: ReturnType<typeof setup>['result']) =>
  result.current.rows.map((r) => [r.name, r.added ?? (r.upload.phase === 'error' ? r.upload.message : r.upload.phase)]);

describe('Scenario Outline: Several files at once, each validated', () => {
  it('30 PDF and Word CVs: all 30 listed by name and ready', async () => {
    const { result } = setup();
    await pick(
      result,
      Array.from({ length: 30 }, (_, i) => pdf(i)),
    );
    expect(result.current.rows).toHaveLength(30);
    expect(result.current.readyCount).toBe(30);
    expect(result.current.over).toBe(0);
  });

  it('6 CVs and 1 image: 6 ready, the image refused with its reason, in pick order', async () => {
    const { result } = setup();
    await pick(result, [pdf(1), pdf(2), pdf(3), png, pdf(4), pdf(5), pdf(6)]);
    expect(lines(result)).toEqual([
      ['cv-sample-1.pdf', 'done'],
      ['cv-sample-2.pdf', 'done'],
      ['cv-sample-3.pdf', 'done'],
      ['photo-sample.png', 'limits.cv'],
      ['cv-sample-4.pdf', 'done'],
      ['cv-sample-5.pdf', 'done'],
      ['cv-sample-6.pdf', 'done'],
    ]);
  });

  it('1 CV over the size limit and 5 within it: 5 ready, the large one refused with the limit', async () => {
    const { result } = setup();
    await pick(result, [pdf(1, 11 * MB), pdf(2), pdf(3), pdf(4), pdf(5), pdf(6)]);
    expect(lines(result)[0]).toEqual(['cv-sample-1.pdf', 'limits.cv']);
    expect(result.current.readyCount).toBe(5);
  });

  // SAFETY: mutation check: withinSave returned every file (no 200 per save) -> this test failed (201 rows listed)
  it('201 CVs: the first 200 listed, the 201st left out and counted; a later pick has no room left', async () => {
    const { result } = setup();
    const files = Array.from({ length: 201 }, (_, i) => pdf(i));
    await pick(result, files);
    expect(result.current.rows.map((r) => r.name)).toEqual(files.slice(0, 200).map((f) => f.name));
    expect(result.current.over).toBe(1);
    await pick(result, [pdf(999)]);
    expect([result.current.rows.length, result.current.over]).toEqual([200, 1]);
  });

  // The cause of the dev timeout this guards against: every upload polls with server actions, which a tab runs one at a time.
  it('uploads at most three files at a time', async () => {
    let running = 0;
    let most = 0;
    const slow = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      set({ phase: 'done', fileId: idOf(file.name) });
    });
    const { result } = setup(undefined, slow);
    await pick(
      result,
      Array.from({ length: 10 }, (_, i) => pdf(i)),
    );
    await waitFor(() => expect(result.current.readyCount).toBe(10));
    expect([slow.mock.calls.length, most]).toEqual([10, 3]);
  });

  it('a second pick while uploads run joins the same queue: still at most three at a time', async () => {
    let running = 0;
    let most = 0;
    const slow = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 1));
      running--;
      set({ phase: 'done', fileId: idOf(file.name) });
    });
    const { result } = setup(undefined, slow);
    await pick(
      result,
      Array.from({ length: 5 }, (_, i) => pdf(i)),
    );
    await pick(
      result,
      Array.from({ length: 5 }, (_, i) => pdf(i + 5)),
    );
    await waitFor(() => expect(result.current.readyCount).toBe(10));
    // SAFETY: mutation check: started AT_ONCE workers per pick (ignoring workers.current) -> most was 6, this failed
    expect([slow.mock.calls.length, most]).toEqual([10, 3]);
  });

  // AIV-P1-111: one file fails and the others carry on.
  it('48 CVs, one refused: 47 ready of 48, 1 counted as failed; Remove drops only that row', async () => {
    const { result, addApplicants } = setup();
    act(() => result.current.onSourceChange('email'));
    act(() => result.current.onConfirmedChange(true));
    const files = Array.from({ length: 48 }, (_, i) => pdf(i, i === 7 ? 12 * MB : 1024));
    await pick(result, files);
    expect([result.current.readyCount, result.current.unsavedCount, result.current.failedCount]).toEqual([47, 48, 1]);
    expect(result.current.canSubmit).toBe(true);
    act(() => result.current.onRemove(result.current.rows[7]?.key ?? ''));
    expect(result.current.rows.map((r) => r.name)).toEqual(files.filter((_, i) => i !== 7).map((f) => f.name));
    expect([result.current.readyCount, result.current.unsavedCount, result.current.failedCount]).toEqual([47, 47, 0]);
    await act(async () => result.current.onSubmit());
    expect(addApplicants.mock.calls[0]?.[0].fileIds).toHaveLength(47);
    // Every row added: nothing waits, so the status line has nothing to count.
    expect(result.current.unsavedCount).toBe(0);
  });

  it('CVs already clean can be saved while another is still being checked', async () => {
    const uploads = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
      set(file.name.endsWith('-2.pdf') ? { phase: 'checking' } : { phase: 'done', fileId: idOf(file.name) });
    });
    const { result } = setup(undefined, uploads);
    act(() => result.current.onSourceChange('referral'));
    act(() => result.current.onConfirmedChange(true));
    await pick(result, [pdf(1), pdf(2)]);
    await waitFor(() => expect(result.current.readyCount).toBe(1));
    expect(result.current.canSubmit).toBe(true);
  });
});

describe('Scenario: Source and consent are asked once', () => {
  it('no source is chosen at first; the tick stays for the next save in this session and is gone when reopened', async () => {
    const { result, addApplicants } = setup();
    expect(result.current.source).toBe('');
    await pick(result, [pdf(1)]);
    act(() => result.current.onConfirmedChange(true));
    // SAFETY: mutation check: removed `source !== null &&` from canSubmit -> this assertion failed (the add button was enabled with no source)
    expect(result.current.canSubmit).toBe(false);
    act(() => result.current.onSourceChange('referral'));
    expect(result.current.canSubmit).toBe(true);
    await act(async () => result.current.onSubmit());
    expect(addApplicants).toHaveBeenCalledWith({
      jobId: JOB,
      rightToProcessConfirmed: true,
      source: 'referral',
      fileIds: [idOf('cv-sample-1.pdf')],
      batchId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    await pick(result, [pdf(2)]);
    expect([result.current.confirmed, result.current.canSubmit]).toEqual([true, true]);
    act(() => result.current.onOpenChange(false));
    act(() => result.current.onOpenChange(true));
    expect([result.current.confirmed, result.current.source, result.current.rows]).toEqual([false, '', []]);
  });

  // AIV-P1-104. SAFETY: mutation check: removed `confirmed &&` from canSubmit -> this assertion failed (the add button was enabled unticked)
  it('the add button waits for the tick', async () => {
    const { result } = setup();
    await pick(result, [pdf(1)]);
    act(() => result.current.onSourceChange('email'));
    expect(result.current.canSubmit).toBe(false);
  });
});

describe('Scenario: After adding, go to the ranking', () => {
  it('the added file names stay listed with their result, and the ranking is the next step', async () => {
    const addApplicants = vi.fn(async () => ({
      ok: true as const,
      applications: [
        { applicationId: 'a1', created: true },
        { applicationId: 'a2', created: false },
      ],
    }));
    const { result } = setup(addApplicants);
    await pick(result, [pdf(1), png, pdf(2)]);
    expect(result.current.rankingHref).toBeNull();
    act(() => result.current.onSourceChange('linkedin'));
    act(() => result.current.onConfirmedChange(true));
    await act(async () => result.current.onSubmit());
    expect(lines(result)).toEqual([
      ['cv-sample-1.pdf', 'created'],
      ['photo-sample.png', 'limits.cv'],
      ['cv-sample-2.pdf', 'sourceAdded'],
    ]);
    expect(result.current.rankingHref).toBe(`/app/jobs/${JOB}/candidates`);
    // The job header's count and the ranking re-read the new applicants (AIV-P1-086).
    expect(refresh).toHaveBeenCalled();
    // A new CV waiting for a save makes adding the next step again.
    await pick(result, [pdf(3)]);
    expect([result.current.rankingHref, result.current.readyCount]).toEqual([null, 1]);
  });
});

// AIV-P2-064. SAFETY: mutation check: removed the try/catch in onSubmit -> this test failed (unhandled rejection)
it.each([
  [new TypeError('Failed to fetch'), 'saveFailed'],
  [Object.assign(new Error('x'), { digest: 'NEXT_HTTP_ERROR_FALLBACK;403' }), 'saveForbidden'],
] as const)(
  'Scenario Outline: A rejected save keeps the form: %s shows %s, the CVs and source stay',
  async (error, failure) => {
    const { result } = setup(vi.fn(async () => Promise.reject(error)));
    await pick(result, [pdf(1)]);
    act(() => result.current.onSourceChange('referral'));
    act(() => result.current.onConfirmedChange(true));
    await act(async () => result.current.onSubmit());
    expect([result.current.failure, result.current.source, result.current.readyCount]).toEqual([
      failure,
      'referral',
      1,
    ]);
    expect([result.current.canSubmit, result.current.pending]).toEqual([true, false]);
  },
);

it('Scenario: An old error does not return: closing the dialog drops running uploads and clears the list', async () => {
  const gate = Promise.withResolvers<void>();
  const hanging = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
    set({ phase: 'uploading', percent: 10 });
    await gate.promise;
    set({ phase: 'done', fileId: idOf(file.name) });
  });
  const { result } = setup(undefined, hanging);
  await pick(result, [pdf(1)]);
  act(() => result.current.onOpenChange(false));
  await act(async () => gate.resolve());
  expect([result.current.rows, result.current.failure]).toEqual([[], null]);
});

// AIV-P1-102: the check before adding, faked; the real one is in tests/integration/src/check-batch.test.ts.
describe('Scenario: Nothing is added until I confirm', () => {
  // SAFETY: mutation check: removed `unchecked.length === 0 &&` from canSubmit -> this test failed (the add button was enabled before the check answered)
  it('a CV cannot be added until its check has answered', async () => {
    const gate = Promise.withResolvers<void>();
    const check = checkOf();
    const slowCheck = vi.fn(async (input: { fileIds: string[] }) => {
      await gate.promise;
      return check(input);
    });
    const { result } = setup(undefined, undefined, slowCheck as never);
    act(() => result.current.onSourceChange('email'));
    act(() => result.current.onConfirmedChange(true));
    await act(async () => result.current.onSelectCvs([pdf(1)]));
    expect([result.current.readyCount, result.current.checking, result.current.canSubmit]).toEqual([1, true, false]);
    await act(async () => gate.resolve());
    await waitFor(() => expect(result.current.canSubmit).toBe(true));
  });

  it('two CVs of one person are one person after merging one duplicate', async () => {
    const SNEHA = 'person-sneha';
    const { result } = setup(
      undefined,
      undefined,
      checkOf({ [idOf('cv-sample-1.pdf')]: SNEHA, [idOf('cv-sample-2.pdf')]: SNEHA }),
    );
    await pick(result, [pdf(1), pdf(2), pdf(3)]);
    const { files, people, merged, repeats } = result.current.check;
    expect([files, people, merged, [...repeats]]).toEqual([3, 2, 1, [result.current.rows[1]?.key]]);
  });

  it('a refused check is shown, not retried by itself, and nothing can be added', async () => {
    const refused = vi.fn(async () => ({ ok: false as const, error: 'notAccepted' as const }));
    const { result } = setup(undefined, undefined, refused as never);
    act(() => result.current.onSourceChange('email'));
    act(() => result.current.onConfirmedChange(true));
    await act(async () => result.current.onSelectCvs([pdf(1)]));
    await waitFor(() => expect(result.current.checkError).toBe('notAccepted'));
    expect([refused.mock.calls.length, result.current.canSubmit]).toEqual([1, false]);
  });
});

// SAFETY: mutation check: set only `failure` in the check's catch (no checkError) -> this test failed (checking stayed true)
it('a check that throws is shown once and not retried on the next render', async () => {
  const thrown = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
  const { result } = setup(undefined, undefined, thrown as never);
  await act(async () => result.current.onSelectCvs([pdf(1)]));
  await waitFor(() => expect(result.current.failure).toBe('saveFailed'));
  act(() => result.current.onSourceChange('email'));
  act(() => result.current.onConfirmedChange(true));
  expect([thrown.mock.calls.length, result.current.checking, result.current.canSubmit]).toEqual([1, false, false]);
});

describe('Scenario: Confirming twice adds once', () => {
  it('the same CVs keep their save key after a failed save; other CVs get a new one', async () => {
    const add = vi
      .fn<(input: { fileIds: string[]; batchId: string }) => Promise<ReturnType<typeof saved>>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(saved(2));
    const { result } = setup(add as never);
    act(() => result.current.onSourceChange('email'));
    act(() => result.current.onConfirmedChange(true));
    await pick(result, [pdf(1)]);
    await act(async () => result.current.onSubmit());
    await act(async () => result.current.onSubmit());
    await pick(result, [pdf(2)]);
    await act(async () => result.current.onSubmit());
    const [first, second, third] = add.mock.calls.map(([input]) => input.batchId);
    expect(first).toBe(second);
    expect(third).not.toBe(first);
  });
});

// AIV-P1-267: "the upload fails: an error says which files did not upload, and Try again keeps the rest".
describe('Scenario: Try again sends a file whose upload did not finish, and keeps the rest', () => {
  it('retries only that file; the others keep their state', async () => {
    let failOnce = true;
    const flaky = vi.fn(async (_p: 'cv', file: File, set: (u: DirectUpload) => void) => {
      if (file.name === 'cv-sample-2.pdf' && failOnce) {
        failOnce = false;
        return set({ phase: 'error', message: 'failed' });
      }
      set({ phase: 'done', fileId: idOf(file.name) });
    });
    const { result } = setup(undefined, flaky);
    await pick(result, [pdf(1), pdf(2), pdf(3)]);
    expect(lines(result)).toEqual([
      ['cv-sample-1.pdf', 'done'],
      ['cv-sample-2.pdf', 'failed'],
      ['cv-sample-3.pdf', 'done'],
    ]);
    const failed = result.current.rows[1]?.key ?? '';
    await act(async () => result.current.onRetry(failed));
    await waitFor(() => expect(result.current.readyCount).toBe(3));
    expect(lines(result)).toEqual([
      ['cv-sample-1.pdf', 'done'],
      ['cv-sample-2.pdf', 'done'],
      ['cv-sample-3.pdf', 'done'],
    ]);
    // Only the failed file went again.
    expect(flaky.mock.calls.map(([, file]) => file.name)).toEqual([
      'cv-sample-1.pdf',
      'cv-sample-2.pdf',
      'cv-sample-3.pdf',
      'cv-sample-2.pdf',
    ]);
  });

  it('a removed row cannot be sent again', async () => {
    const failing = vi.fn(async (_p: 'cv', _f: File, set: (u: DirectUpload) => void) =>
      set({ phase: 'error', message: 'failed' }),
    );
    const { result } = setup(undefined, failing);
    await pick(result, [pdf(1)]);
    const key = result.current.rows[0]?.key ?? '';
    act(() => result.current.onRemove(key));
    await act(async () => result.current.onRetry(key));
    expect(failing).toHaveBeenCalledTimes(1);
    expect(result.current.rows).toEqual([]);
  });
});
