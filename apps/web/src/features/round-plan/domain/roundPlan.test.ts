import { describe, expect, it } from 'vitest';
import { blankRound, canAdd, moveRound, testsOf } from './roundPlan.ts';

// AIV-P2-096: the editor's pure rules.
const named = (name: string) => ({ ...blankRound(), name });

describe('round plan editor rules', () => {
  it('reads what a round tests: no list is the gaps, an empty list or no rubric to choose from is none', () => {
    expect(testsOf({ competencyIds: null }, true)).toBe('gaps');
    expect(testsOf({ competencyIds: ['c1'] }, true)).toBe('chosen');
    expect(testsOf({ competencyIds: [] }, true)).toBe('none');
    expect(testsOf({ competencyIds: ['c1'] }, false)).toBe('none');
  });

  it('moves a round within the plan and leaves it alone past either end', () => {
    const plan = [named('Screen'), named('Technical'), named('Panel')];
    expect(moveRound(plan, 2, 0).map((r) => r.name)).toEqual(['Panel', 'Screen', 'Technical']);
    expect(moveRound(plan, 0, -1)).toEqual(plan);
    expect(moveRound(plan, 2, 3)).toEqual(plan);
  });

  it('adds rounds up to ten', () => {
    expect(canAdd(Array.from({ length: 9 }, blankRound))).toBe(true);
    expect(canAdd(Array.from({ length: 10 }, blankRound))).toBe(false);
  });
});
