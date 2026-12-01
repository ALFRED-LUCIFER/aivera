// A job's evidence by competency (AIV-P1-105): the strength word behind each competency of a stored result. Pure.
// AGENTS.md 1.6: a claim, or work not yet inspectable, reads "claim" and is never shown stronger than that.
import { STRENGTHS, type Provenance, type Strength } from '@credalent/evidence';
import type { CompetencyResult } from './assess.ts';

/** Work someone can inspect: sent by the candidate or confirmed by a second source, as `counts` reads it. */
const INSPECTABLE: readonly Provenance[] = ['corroborated', 'submitted'];

/**
 * The strongest strength among the items the result cites for the competency (behind the proven level or toward the
 * claimed level only) that rest on inspectable work; `claim` when every cited item is a claim or awaits its authorship
 * check; null when it cites nothing (no evidence at all). A contradicted item is left out: two sources disagree.
 * A citation that is not an evidence item (an interview id, AIV-P1-117) is not in `items` and adds nothing.
 */
// shortcut: an interview-based change cites an interview, not an item, so its strength is not shown here; read the
// interview changes when the matrix must show the interviewer's word.
export function cellStrength(
  result: Pick<CompetencyResult, 'proven' | 'claimItemIds'>,
  items: ReadonlyMap<string, { strength: Strength; provenance: Provenance }>,
): Strength | null {
  const cited = [...result.proven.itemIds, ...result.claimItemIds]
    .flatMap((id) => items.get(id) ?? [])
    .filter((item) => item.provenance !== 'contradictory');
  if (cited.length === 0) return null;
  const inspectable = cited.filter((item) => INSPECTABLE.includes(item.provenance));
  // SAFETY: a claim-provenance item stored Supporting (a CV line) reads "claim", never "supporting".
  return STRENGTHS.find((s) => inspectable.some((item) => item.strength === s)) ?? 'claim';
}
