/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useDuplicateController } from './useDuplicateController.ts';

// AIV-P1-133: "Resolve" on a duplicate note. Synthetic opaque ids only.
const FLAG = '0190d4a2-0000-7000-8000-0000000f1a90';
const resolveDuplicate = vi.fn();

const open = () => {
  const hook = renderHook(() => useDuplicateController({ resolveDuplicate }));
  act(() => hook.result.current.onOpenChange(FLAG, true));
  return hook.result;
};

beforeEach(() => vi.resetAllMocks());

describe('Resolve', () => {
  it('Confirm sends the flag and the reason picked, then closes', async () => {
    resolveDuplicate.mockResolvedValue({ ok: true });
    const result = open();
    act(() => result.current.onResolutionChange('shared_group_project'));
    await act(async () => result.current.onConfirm());
    expect(resolveDuplicate).toHaveBeenCalledExactlyOnceWith({ flagId: FLAG, resolution: 'shared_group_project' });
    expect(result.current.flagId).toBeNull();
  });

  it('Cancel writes nothing, and opening again starts with no reason picked', () => {
    const result = open();
    act(() => result.current.onResolutionChange('needs_follow_up'));
    act(() => result.current.onOpenChange(FLAG, false));
    expect(result.current.flagId).toBeNull();
    act(() => result.current.onOpenChange(FLAG, true));
    expect(result.current.resolution).toBeNull();
    expect(resolveDuplicate).not.toHaveBeenCalled();
  });

  it('Confirm with no reason sends nothing', async () => {
    const result = open();
    await act(async () => result.current.onConfirm());
    expect(resolveDuplicate).not.toHaveBeenCalled();
  });

  it('a failed confirm keeps the dialog open with its reason and says so', async () => {
    resolveDuplicate.mockRejectedValue(new TypeError('Failed to fetch'));
    const result = open();
    act(() => result.current.onResolutionChange('same_template'));
    await act(async () => result.current.onConfirm());
    expect(result.current).toMatchObject({ flagId: FLAG, resolution: 'same_template', failed: true });
  });
});
