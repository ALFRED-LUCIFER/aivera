/** @vitest-environment jsdom */
import { getTranslations } from '@credalent/i18n';
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useChangeOwnerController } from './useChangeOwnerController.ts';
import { useCloseJobController } from './useCloseJobController.ts';

// AIV-P1-290: each confirm's reason starts from an editable default. Synthetic opaque ids and the persona job only.
const JOB = '0190d4a2-0000-7000-8000-000000001023';
const OWNER = '0190d4a2-0000-7000-8000-000000001024';
const TITLE = 'Senior QA Automation Engineer (E2E run 6 Dec)';
const refresh = vi.fn();
const closeJob = vi.fn();
const changeHiringOwner = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

beforeEach(() => vi.resetAllMocks());

describe('Scenario Outline: The reason is pre-filled and editable', () => {
  it('reads each default with the job title', async () => {
    const t = await getTranslations('en', 'Asia/Dubai');
    expect(t('rubric.decide.defaultReason', { version: 1, job: TITLE })).toBe(
      'Approved scoring guide version 1 for Senior QA Automation Engineer (E2E run 6 Dec)',
    );
    expect(t('jobHeader.close.defaultReasonHired', { job: TITLE })).toBe(
      'Closed Senior QA Automation Engineer (E2E run 6 Dec) after the hire',
    );
    expect(t('jobHeader.close.defaultReason', { job: TITLE })).toBe(`Closed ${TITLE}`);
    expect(t('jobHeader.reopen.defaultReason', { job: TITLE })).toBe(`Reopened ${TITLE}`);
    expect(t('decisionPack.hire.preview.defaultReason', { job: TITLE })).toBe(`Hired for ${TITLE}`);
    expect(t('ranking.pack.defaultName', { job: TITLE })).toBe(
      'Senior QA Automation Engineer (E2E run 6 Dec) shortlist',
    );
  });

  // SAFETY: mutation check: sent defaultReason instead of the reason state from onConfirm -> this test failed (sent the default)
  it('close: the default fills an empty reason on open; the edited text is what is sent', async () => {
    closeJob.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useCloseJobController(JOB, false, `Closed ${TITLE}`, { closeJob }));
    expect(result.current.reason).toBe('');
    act(() => result.current.onOpenChange(true));
    expect(result.current.reason).toBe(`Closed ${TITLE}`);
    act(() => result.current.onReasonChange('Position filled by an internal move'));
    // Closing and reopening the dialog keeps what the person wrote.
    act(() => result.current.onOpenChange(false));
    act(() => result.current.onOpenChange(true));
    expect(result.current.reason).toBe('Position filled by an internal move');
    await act(() => result.current.onConfirm());
    expect(closeJob).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      reopen: false,
      reason: 'Position filled by an internal move',
    });
  });

  it('close: a cleared default is still refused, nothing sent', async () => {
    const { result } = renderHook(() => useCloseJobController(JOB, false, `Closed ${TITLE}`, { closeJob }));
    act(() => result.current.onOpenChange(true));
    act(() => result.current.onReasonChange(''));
    await act(() => result.current.onConfirm());
    expect(result.current.reasonError).toBe(true);
    expect(closeJob).not.toHaveBeenCalled();
  });

  it('hiring owner: the default fills the reason on open and is sent as confirmed', async () => {
    changeHiringOwner.mockResolvedValue({ ok: true });
    const change = { currentUserId: null, options: [{ userId: OWNER, name: 'Huda Client' }] };
    const { result } = renderHook(() =>
      useChangeOwnerController(JOB, change, `Assigned a hiring owner to ${TITLE}`, { changeHiringOwner }),
    );
    act(() => result.current.onOpenChange(true));
    act(() => result.current.onOwnerChange(OWNER));
    expect(result.current.reason).toBe(`Assigned a hiring owner to ${TITLE}`);
    await act(() => result.current.onConfirm());
    expect(changeHiringOwner).toHaveBeenCalledExactlyOnceWith({
      jobId: JOB,
      ownerId: OWNER,
      reason: `Assigned a hiring owner to ${TITLE}`,
    });
  });
});
