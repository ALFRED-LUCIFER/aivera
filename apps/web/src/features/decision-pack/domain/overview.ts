import type { NeedRow } from '@/features/evidence-profile/domain/needs.ts';

// AIV-P1-175: the top of the hiring owner's shortlist, computed from levels, never written by a model. A claim counts
// zero (AGENTS.md 1.6): only the proven level meets a need, never the claimed one.

/** A row of "Side by side": the pack's rubric competency, heaviest first. */
export type OverviewCompetency = { competencyId: string; name: string; weightPercent: number; needed: number };

/** A member's levels from the assessment they joined with; null once it was replaced ("Not yet available"). */
type Levels = { levels: readonly NeedRow[] | null };

const meets = (row: NeedRow) => row.proven >= row.needed;

/** The competencies at least one member is proven at the needed level on, in `competencies` order. */
export const metCompetencies = (competencies: readonly OverviewCompetency[], members: readonly Levels[]) =>
  competencies.filter((c) => members.some((m) => m.levels?.some((r) => r.competencyId === c.competencyId && meets(r))));

/** The line under the table: who leads, and on what. Indexes are into `members` (pack order). */
export type OverviewLine =
  | { key: 'none' }
  | { key: 'closest'; leader: number; on: string[] }
  | { key: 'met'; leader: number; met: string[]; total: number };

/**
 * The leader is the member highest-proven on the most competencies; a tie goes to pack order. Once anyone meets a need
 * the leader is first the member meeting the most, so the line never names someone proven on none of them. Members
 * with no levels are left out; null when no one has any.
 */
export function overviewLine(
  competencies: readonly OverviewCompetency[],
  members: readonly Levels[],
): OverviewLine | null {
  const rowOf = (m: Levels, c: OverviewCompetency) => m.levels?.find((r) => r.competencyId === c.competencyId);
  const best = competencies.map((c) => Math.max(0, ...members.map((m) => rowOf(m, c)?.proven ?? 0)));
  // The competencies a member is the highest proven on, ignoring a highest of 0: nothing proven leads nothing.
  const top = (m: Levels) => competencies.filter((c, i) => (best[i] ?? 0) > 0 && rowOf(m, c)?.proven === best[i]);
  const ranked = members
    .map((m, index) => ({ index, m, met: m.levels?.filter(meets).length ?? 0, top: top(m) }))
    .filter((x) => x.m.levels !== null)
    .toSorted((a, b) => b.met - a.met || b.top.length - a.top.length || a.index - b.index);
  const lead = ranked[0];
  if (!lead) return null;
  if (lead.met > 0) {
    const met = competencies.filter((c) => {
      const row = rowOf(lead.m, c);
      return row !== undefined && meets(row);
    });
    return { key: 'met', leader: lead.index, met: met.map((c) => c.name), total: competencies.length };
  }
  if (lead.top.length === 0) return { key: 'none' };
  const gap = (c: OverviewCompetency) => c.needed - (rowOf(lead.m, c)?.proven ?? 0);
  // Closest first; equal gaps keep the rubric's order (heaviest first).
  const on = lead.top.toSorted((a, b) => gap(a) - gap(b)).slice(0, 2);
  return { key: 'closest', leader: lead.index, on: on.map((c) => c.name) };
}
