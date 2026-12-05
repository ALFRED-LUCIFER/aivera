import type { RankingRow } from '@credalent/assessment';

// AIV-P1-256: one status line for a candidate, the same on the Fit card and on their ranking row. Pure: it reads only
// what the assessment already computed, and adds no score, query or AI call. It orders attention and decides nothing
// (AGENTS.md 1.5): no key is a verdict, and the error status ("Contradiction") is never used.

/** What a status line reads from a ranking row. */
export type GlanceRow = Pick<RankingRow, 'backedScore' | 'meetsNeed' | 'competencyCount' | 'band'>;

/**
 * The status line: a message key under `ranking.glance`, its values, and the shared StatusBadge's status.
 * "On paper" is Informational, not the amber "Needs validation": an amber pill on a claim read as a failed check
 * (AIV-P1-165 §10), and nothing here failed.
 */
export type Glance = {
  key: 'strongestOnPaper' | 'onPaper' | 'meetsAll' | 'meetsSome';
  meets: number;
  count: number;
  status: 'supported' | 'informational';
};

/**
 * `row`'s status among the job's ranked `rows`. With nothing inspected (a backed score of 0) the candidate is "on
 * paper": a claim counts zero, so they are never "meets" (AGENTS.md 1.6). "Strongest on paper" is said only of a
 * candidate alone in the highest claims-only band: within a shared band the order is not repeatable (AIV-P1-244).
 */
export function glanceStatus(row: GlanceRow, rows: readonly GlanceRow[]): Glance {
  const figures = { meets: row.meetsNeed, count: row.competencyCount };
  // SAFETY: a claims-only candidate is "on paper" whatever `meetsNeed` says.
  if (row.backedScore === 0) {
    const bands = rows.flatMap((r) => (r.backedScore === 0 && r.band ? [r.band.from] : []));
    const top = Math.max(...bands);
    const alone = row.band?.from === top && bands.filter((from) => from === top).length === 1;
    return { key: alone ? 'strongestOnPaper' : 'onPaper', ...figures, status: 'informational' };
  }
  return row.competencyCount > 0 && row.meetsNeed === row.competencyCount
    ? { key: 'meetsAll', ...figures, status: 'supported' }
    : { key: 'meetsSome', ...figures, status: 'informational' };
}

/** Whether the status already says nothing was inspected, so the row's reason line need not repeat it. */
export const saysNothingInspected = (glance: Glance | undefined) =>
  glance?.key === 'onPaper' || glance?.key === 'strongestOnPaper';
