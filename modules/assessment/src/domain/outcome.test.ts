import { describe, expect, it } from 'vitest';
import { outcomeOf } from './outcome.ts';

// AIV-P1-127: the interview's rating against the competency's prior strength.
describe('outcomeOf', () => {
  // SAFETY: mutation check: counted Not shown on any prior as contradicted -> this test failed
  it('Not shown on strong, independently corroborated evidence contradicts it; on weaker evidence or a claim, nothing', () => {
    expect(outcomeOf('not_shown', 'strong')).toBe('contradicted');
    expect(outcomeOf('not_shown', 'medium')).toBeNull();
    expect(outcomeOf('not_shown', 'claim')).toBeNull();
    expect(outcomeOf('not_shown', null)).toBeNull();
  });

  it('Clearly or Strongly shown confirms backed evidence, and is new evidence over a claim or a gap', () => {
    for (const rating of ['clearly_shown', 'strongly_shown'] as const) {
      expect(outcomeOf(rating, 'supporting')).toBe('confirmed');
      expect(outcomeOf(rating, 'medium')).toBe('confirmed');
      expect(outcomeOf(rating, 'strong')).toBe('confirmed');
      expect(outcomeOf(rating, 'claim')).toBe('new_evidence');
      expect(outcomeOf(rating, null)).toBe('new_evidence');
    }
  });

  it('Partly shown counts as none of them', () => {
    expect(outcomeOf('partly_shown', 'strong')).toBeNull();
    expect(outcomeOf('partly_shown', null)).toBeNull();
  });
});
