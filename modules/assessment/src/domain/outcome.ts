// How an interview's rating of a competency stands against the evidence before it (AIV-P1-127). Pure. A count for
// operators on whether interviews bear out the prior evidence; nothing scores or ranks from it (AGENTS.md 1.5).
import type { Strength } from '@credalent/evidence';
import type { Rating } from './scoreChange.ts';

export const OUTCOMES = ['confirmed', 'contradicted', 'new_evidence'] as const;
export type Outcome = (typeof OUTCOMES)[number];

/**
 * `confirmed`: Clearly or Strongly shown where inspected work already backed the competency (supporting, medium or
 * strong). `contradicted`: Not shown where the evidence was strong (independently corroborated). `new_evidence`:
 * Clearly or Strongly shown where there was only a claim or nothing. Partly shown, and Not shown on weaker evidence or
 * a claim, count as none of them (null).
 */
export function outcomeOf(rating: Rating, prior: Strength | null): Outcome | null {
  if (rating === 'clearly_shown' || rating === 'strongly_shown')
    return prior === null || prior === 'claim' ? 'new_evidence' : 'confirmed';
  return rating === 'not_shown' && prior === 'strong' ? 'contradicted' : null;
}
