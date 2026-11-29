/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { RoundPlanData } from '../domain/roundPlan.ts';
import { useRoundPlanController } from './useRoundPlanController.ts';

// AIV-P2-096: the round plan editor's controller. The save action is replaced; synthetic competency names only.
const save = vi.hoisted(() => vi.fn(async () => 'saved' as const));
vi.mock('../services/saveRoundPlan.ts', () => ({ saveRoundPlan: save }));

const data: RoundPlanData = {
  jobId: '0190d4a2-0000-7000-9000-000000001031',
  rounds: [
    { name: 'Screen', format: 'phone', competencyIds: [] },
    { name: 'Technical', format: 'video_call', competencyIds: null },
  ],
  source: 'job',
  competencies: [
    { id: 'c1', name: 'System design' },
    { id: 'c2', name: 'Debugging' },
  ],
  canEdit: true,
  roundsInUse: 0,
};

describe('useRoundPlanController', () => {
  it('"Competencies I choose" starts from every competency; unticking them all leaves a round that tests none', () => {
    const { result } = renderHook(() => useRoundPlanController(data));
    act(() => result.current.onTests(1, 'chosen'));
    expect(result.current.rounds[1]?.competencyIds).toEqual(['c1', 'c2']);
    act(() => result.current.onToggle(1, 'c1', false));
    act(() => result.current.onToggle(1, 'c2', false));
    expect(result.current.rounds[1]?.competencyIds).toEqual([]);
  });

  it('a moved round keeps its key and its fields; a change clears the last outcome', async () => {
    const { result } = renderHook(() => useRoundPlanController(data));
    const [first, second] = result.current.keys;
    act(() => result.current.onMove(1, 0));
    expect(result.current.keys).toEqual([second, first]);
    expect(result.current.rounds.map((r) => r.name)).toEqual(['Technical', 'Screen']);
    await act(async () => result.current.onSave());
    expect(save).toHaveBeenCalledWith(data.jobId, result.current.rounds);
    expect(result.current.outcome).toBe('saved');
    act(() => result.current.onName(0, 'Systems'));
    expect(result.current.outcome).toBeNull();
  });
});
