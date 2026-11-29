import { describe, expect, it } from 'vitest';
import { windowLimiter } from './rateLimit.ts';

describe('windowLimiter (AIV-P1-041, the upload portal is rate limited)', () => {
  // SAFETY: mutation check: returned true unconditionally -> this test failed
  it('allows `limit` calls per window and key, refuses the next, and allows again in the next window', () => {
    const allow = windowLimiter(2, 1000);
    expect([allow('a', 0), allow('a', 10), allow('a', 20)]).toEqual([true, true, false]);
    expect(allow('b', 20)).toBe(true);
    expect(allow('a', 1000)).toBe(true);
  });

  it('stays bounded: past `maxKeys` addresses the table starts over', () => {
    const allow = windowLimiter(1, 1000, 2);
    allow('a', 0);
    allow('b', 0);
    expect(allow('c', 0)).toBe(true);
    expect(allow('a', 0)).toBe(true);
  });
});
