/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useFeedbackController } from './useFeedbackController.ts';

// AIV-P1-126: one controller per page area, one view per AI output. The server action is replaced.
vi.mock('../services/recordFeedback.ts', () => ({}));

const RANK = { subjectKind: 'ranking', subjectId: 'r1' } as const;
const WHY = { subjectKind: 'explanation', subjectId: 'r1' } as const;

describe('useFeedbackController', () => {
  it('"Helpful" records at once; "Not helpful" waits for a reason; each output keeps its own state', async () => {
    const recordFeedback = vi.fn(async () => ({ ok: true }) as const);
    const { result } = renderHook(() => useFeedbackController({ recordFeedback }));
    act(() => result.current(RANK).onHelpful());
    await waitFor(() => expect(result.current(RANK).recorded).toBe(true));
    expect(recordFeedback).toHaveBeenCalledWith({ ...RANK, verdict: 'helpful', reasonCode: null });
    expect(result.current(WHY).recorded).toBe(false);

    act(() => result.current(WHY).onAsk('not_helpful'));
    act(() => result.current(WHY).onSend());
    expect(recordFeedback).toHaveBeenCalledTimes(1);
    act(() => result.current(WHY).onReasonChange('evidence_undervalued'));
    act(() => result.current(WHY).onSend());
    await waitFor(() => expect(result.current(WHY).recorded).toBe(true));
    expect(recordFeedback).toHaveBeenLastCalledWith({
      ...WHY,
      verdict: 'not_helpful',
      reasonCode: 'evidence_undervalued',
    });
    expect(result.current(WHY).asking).toBeNull();
  });

  it('a refused or failed send says it failed and keeps the reason', async () => {
    const recordFeedback = vi.fn(async () => ({ ok: false, error: 'failed' }) as const);
    const { result } = renderHook(() => useFeedbackController({ recordFeedback }));
    act(() => result.current(WHY).onAsk('corrected'));
    act(() => result.current(WHY).onReasonChange('unclear'));
    act(() => result.current(WHY).onSend());
    await waitFor(() => expect(result.current(WHY).failed).toBe(true));
    expect(result.current(WHY)).toMatchObject({ asking: 'corrected', reason: 'unclear', recorded: false });
  });

  // SAFETY: mutation check: kept `recorded` while sending again -> this test failed (thanks and the error together)
  it('a second verdict that fails clears the earlier thanks', async () => {
    const recordFeedback = vi
      .fn()
      .mockResolvedValueOnce({ ok: true })
      .mockResolvedValueOnce({ ok: false, error: 'failed' });
    const { result } = renderHook(() => useFeedbackController({ recordFeedback }));
    act(() => result.current(RANK).onHelpful());
    await waitFor(() => expect(result.current(RANK).recorded).toBe(true));
    act(() => result.current(RANK).onHelpful());
    await waitFor(() => expect(result.current(RANK).failed).toBe(true));
    expect(result.current(RANK).recorded).toBe(false);
  });
});
