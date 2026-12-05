// @vitest-environment jsdom
import type { ShareSummary } from '@credalent/decisions';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ownerAnswers } from '../domain/pack.ts';
import { useRecordDecisionsController } from './useRecordDecisionsController.ts';

// AIV-P1-282 Scenario: Recording decisions starts from the owner's choice. Huda Client chose Interview for Youssef Aziz
// and Not now for Lukas Schmidt; Ayesha starts from those, may change either, and must confirm with a reason. That only a
// recruiter or admin records, audited as the decider, is tests/integration/src/record-decisions.test.ts. Synthetic cast.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const [YOUSSEF, LUKAS, SARA] = ['y', 'l', 's'];
const answered = (at: string, responses: [string, ShareSummary['responses'][number]['choice']][]) =>
  ({
    respondedAt: new Date(at),
    responses: responses.map(([candidateId, choice]) => ({
      candidateId,
      choice,
      feedback: null,
      willJoin: false,
      times: [],
    })),
  }) as Pick<ShareSummary, 'respondedAt' | 'responses'>;

describe('ownerAnswers', () => {
  it('starts from the newest answered link: Interview is Advance, Not now is Hold, a Question starts nothing', () => {
    const links = [
      answered('2026-12-08T10:00:00Z', [
        [YOUSSEF, 'interview'],
        [LUKAS, 'hold'],
        [SARA, 'question'],
      ]),
      answered('2026-12-01T10:00:00Z', [[YOUSSEF, 'hold']]),
      { respondedAt: null, responses: [] },
    ];
    expect(ownerAnswers(links)).toEqual({
      said: { [YOUSSEF]: 'interview', [LUKAS]: 'hold', [SARA]: 'question' },
      choices: { [YOUSSEF]: 'advance', [LUKAS]: 'hold' },
    });
  });
});

describe('Scenario: Recording decisions starts from the owner choice', () => {
  // SAFETY: mutation check: dropped the missing-reason return from onConfirm -> this test failed (recorded with no reason)
  it('pre-fills each decision, marks the owner choice, records nothing until Ayesha confirms with a reason', async () => {
    const recordDecisions = vi.fn().mockResolvedValue({ ok: true, decidedAt: new Date('2026-12-09T09:00:00Z') });
    const members = [{ candidateId: YOUSSEF }, { candidateId: LUKAS }] as Parameters<
      typeof useRecordDecisionsController
    >[0]['members'];
    const { result } = renderHook(() =>
      useRecordDecisionsController({ packId: 'p', members }, { recordDecisions }, [
        answered('2026-12-08T10:00:00Z', [
          [YOUSSEF, 'interview'],
          [LUKAS, 'hold'],
        ]),
      ]),
    );
    expect(result.current.choices).toEqual({ [YOUSSEF]: 'advance', [LUKAS]: 'hold' });
    expect(result.current.ownerChose).toEqual({ [YOUSSEF]: 'interview', [LUKAS]: 'hold' });
    act(() => result.current.onChoose(LUKAS, 'do_not_advance'));
    act(() => result.current.onRecord());
    expect(result.current.previewing).toBe(true);
    await act(async () => expect(await result.current.onConfirm()).toBe(false));
    expect(recordDecisions).not.toHaveBeenCalled();
    act(() => {
      result.current.onReasonChange(YOUSSEF, 'Huda wants to interview him');
      result.current.onReasonChange(LUKAS, 'Evidence short of the level');
    });
    await act(async () => void (await result.current.onConfirm()));
    expect(recordDecisions).toHaveBeenCalledWith({
      packId: 'p',
      decisions: [
        { candidateId: YOUSSEF, decision: 'advance', reason: 'Huda wants to interview him' },
        { candidateId: LUKAS, decision: 'do_not_advance', reason: 'Evidence short of the level' },
      ],
    });
  });
});
