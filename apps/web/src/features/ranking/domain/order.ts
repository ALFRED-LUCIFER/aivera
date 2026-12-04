import type { CandidateRow } from './ranking.ts';

/**
 * The rule that really ordered the rows (AIV-P1-165 §9). Assessment ranks by backed score, then by "up to N", then by
 * who was assessed first; a backed score of 0 ranks by band of "up to N", then who was assessed first (AIV-P1-244).
 * A claim counts zero (AGENTS.md 1.6, owner decision (a)), so when every assessed candidate's backed score is 0
 * the order rests on claims alone and the page must say so. 'none' while nobody is assessed.
 */
export function orderBasis(rows: readonly CandidateRow[]): 'backed' | 'claims' | 'none' {
  const scored = rows.flatMap((row) => (row.score ? [row.score] : []));
  if (scored.length === 0) return 'none';
  return scored.every((score) => score.backedScore === 0) ? 'claims' : 'backed';
}

/** The claims-only band the rule line states (AIV-P1-244): the first row's, as every row of a job shares one width. */
export const claimsBandOf = (rows: readonly CandidateRow[]) => rows.find((row) => row.score?.band)?.score?.band ?? null;
