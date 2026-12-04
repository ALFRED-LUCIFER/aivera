import type { Tx } from '@credalent/db/client';
import { describe, expect, it, vi } from 'vitest';
import { intakeStore } from './repository.ts';

const W = '0190d4a2-0000-7000-8000-0000000000w1';
const MARIA_APP = '0190d4a2-0000-7000-8000-00000000a001';

describe('Scenario: The worker cannot reject (AIV-P1-032): the store refuses before writing', () => {
  // SAFETY: mutation check: removed `assertMayMove(to, by)` from moveStage -> this test failed (the update ran)
  it('a system job moving Maria to "Not advanced" is refused and no update is issued, so her stage is unchanged', async () => {
    // An update that would succeed: only the guard, which runs before any query, can stop it.
    const returning = vi.fn(async () => [{ id: MARIA_APP }]);
    const update = vi.fn(() => ({ set: () => ({ where: () => ({ returning }) }) }));
    const store = intakeStore({ update } as unknown as Tx);
    await expect(store.moveStage(W, MARIA_APP, 'assessing', 'not_advanced', { kind: 'system' })).rejects.toThrow(
      'Only a person can make this decision',
    );
    expect(update).not.toHaveBeenCalled();
    // The same store still moves a system job's other stages.
    await expect(store.moveStage(W, MARIA_APP, 'first_pass_done', 'interview', { kind: 'system' })).resolves.toBe(true);
  });
});
