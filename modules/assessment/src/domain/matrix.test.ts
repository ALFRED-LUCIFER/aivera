import type { Provenance, Strength } from '@credalent/evidence';
import { describe, expect, it } from 'vitest';
import { cellStrength } from './matrix.ts';

const items = new Map<string, { strength: Strength; provenance: Provenance }>([
  ['repo', { strength: 'strong', provenance: 'corroborated' }],
  ['service', { strength: 'medium', provenance: 'submitted' }],
  ['talk', { strength: 'supporting', provenance: 'submitted' }],
  ['cv', { strength: 'supporting', provenance: 'claim' }],
  ['notes', { strength: 'claim', provenance: 'awaiting-defence' }],
  ['unchecked', { strength: 'strong', provenance: 'awaiting-defence' }],
  ['disputed', { strength: 'strong', provenance: 'contradictory' }],
]);

const cited = (proven: string[], claims: string[] = []) =>
  ({
    proven: proven.length ? { level: 3, itemIds: proven } : { level: 0, itemIds: [] },
    claimItemIds: claims,
  }) as Parameters<typeof cellStrength>[0];

describe('cellStrength: the strongest strength per competency', () => {
  it('is the strongest cited item on inspectable work, proven or toward the claimed level only', () => {
    expect(cellStrength(cited(['service', 'repo'], ['cv']), items)).toBe('strong');
    expect(cellStrength(cited(['service']), items)).toBe('medium');
    // Submitted Supporting work backs no level, but it is there to inspect.
    expect(cellStrength(cited([], ['talk']), items)).toBe('supporting');
  });

  // SAFETY: mutation check: `INSPECTABLE.includes(item.provenance)` filter removed -> this test failed ('supporting' and 'strong')
  it('reads "claim" when only claims or work awaiting its authorship check are cited, whatever strength they are stored at', () => {
    expect(cellStrength(cited([], ['cv']), items)).toBe('claim');
    expect(cellStrength(cited([], ['notes', 'unchecked']), items)).toBe('claim');
  });

  it('is null with nothing cited, and leaves out contradicted items and citations that are not evidence items', () => {
    expect(cellStrength(cited([]), items)).toBeNull();
    expect(cellStrength(cited([], ['disputed']), items)).toBeNull();
    expect(cellStrength(cited(['interview-id']), items)).toBeNull();
  });
});
