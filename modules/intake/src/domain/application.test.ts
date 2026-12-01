import { describe, expect, it } from 'vitest';
import { assertMayMove, STAGES, stageAfter } from './application.ts';

describe('Scenario: There is no automatic rejection stage', () => {
  // SAFETY: mutation check: added 'rejected' to STAGES -> this test failed
  it('the stage enum has no value meaning rejected', () => {
    expect(STAGES).toEqual([
      'new',
      'first_pass_done',
      'assessing',
      'interview',
      'in_process',
      'in_pool',
      'withdrawn',
      'round2_shortlist',
      'not_advanced',
    ]);
    expect(STAGES.filter((s) => /reject|declin|fail|disqualif/.test(s))).toEqual([]);
  });
});

describe('Scenario: Record decisions (AIV-P2-012): the stage each decision leads to', () => {
  it('advance moves to the Round 2 shortlist, do not advance to not advanced, and hold keeps the stage', () => {
    expect(stageAfter('advance')).toBe('round2_shortlist');
    expect(stageAfter('do_not_advance')).toBe('not_advanced');
    expect(stageAfter('hold')).toBeNull();
  });
});

describe('Scenario: The worker cannot reject (AIV-P1-032)', () => {
  const HASSAN = '0190d4a2-0000-7000-8000-0000000a55a0';

  // SAFETY: mutation check: removed the `by.kind !== 'user'` refusal -> this test failed (no throw)
  it('a system actor moving anyone to "Not advanced" is refused with "Only a person can make this decision"', () => {
    expect(() => assertMayMove('not_advanced', { kind: 'system' })).toThrow('Only a person can make this decision');
  });

  // SAFETY: mutation check: removed the blank-reason refusal -> this test failed (no throw)
  it('a person with no reason is refused with "Add a reason so the decision can be explained"', () => {
    expect(() => assertMayMove('not_advanced', { kind: 'user', userId: HASSAN, reason: '  ' })).toThrow(
      'Add a reason so the decision can be explained',
    );
  });

  it('a person with a reason may; every other stage stays open to a system job', () => {
    expect(() =>
      assertMayMove('not_advanced', { kind: 'user', userId: HASSAN, reason: 'Withdrew interest on call' }),
    ).not.toThrow();
    for (const stage of STAGES.filter((s) => s !== 'not_advanced'))
      expect(() => assertMayMove(stage, { kind: 'system' })).not.toThrow();
  });
});
