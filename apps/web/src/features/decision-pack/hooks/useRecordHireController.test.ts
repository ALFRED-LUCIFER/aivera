/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useRecordHireController } from './useRecordHireController.ts';

// AIV-P1-290: the hire preview's reason starts from an editable default. Synthetic opaque ids only.
const PACK = '0190d4a2-0000-7000-8000-000000001290';
const SARA = '0190d4a2-0000-7000-8000-000000001291';
const refresh = vi.fn();
const recordHire = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

beforeEach(() => vi.resetAllMocks());

describe('Scenario: The audit records what I confirmed', () => {
  // SAFETY: mutation check: sent defaultReason from onConfirm instead of the reason state -> this test failed
  it('each preview opens with the default reason; the edited text is what is recorded', async () => {
    recordHire.mockResolvedValue({ ok: true });
    const { result } = renderHook(() =>
      useRecordHireController({ packId: PACK }, 'Hired for Senior AI Engineer', { recordHire }),
    );
    act(() => result.current.onOpen(SARA));
    expect(result.current.reason).toBe('Hired for Senior AI Engineer');
    act(() => result.current.onReasonChange('Offer accepted after Round 2.'));
    await act(() => result.current.onConfirm());
    expect(recordHire).toHaveBeenCalledExactlyOnceWith({
      packId: PACK,
      candidateId: SARA,
      reason: 'Offer accepted after Round 2.',
    });
  });
});
