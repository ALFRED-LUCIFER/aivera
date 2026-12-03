// Evidence coverage and thin evidence (AIV-P2-026, AIV-P2-027). Pure: the roles come from the app's composition root,
// which reads each approved job's ranking and rubric through their own contracts.
import type { CoverageCounts } from './metrics.ts';

/** How many of a job's ranking are counted, and the most of them a competency may be backed for and still be thin. */
export const TOP = 10;
export const THIN_MAX = 3;

/** One job with an approved rubric: its competencies, and a strength word per competency for each of its top ranked. */
export type RoleEvidence = {
  jobId: string;
  jobTitle: string;
  competencies: { id: string; name: string; weightPercent: number }[];
  /** The ranking's rows in order (only the first `TOP` count): `null` nothing cited, `claim` a claim, else work. */
  ranked: { candidateId: string; cells: { competencyId: string; strength: string | null }[] }[];
};

/** A competency backed by real work for `THIN_MAX` or fewer of the job's top `TOP`: a gap to close, never a rejection. */
export type ThinCompetency = {
  jobId: string;
  jobTitle: string;
  competencyId: string;
  name: string;
  weightPercent: number;
  backed: number;
  of: number;
  /** The top-ranked candidates whose real work does not back it yet, in ranking order: whom to ask for evidence. */
  unbacked: string[];
};

/**
 * Medium or Strong inspectable work backs a competency, as for the first pass (assessment's `getFirstPass`): Supporting
 * never backs one, a claim counts zero (AGENTS.md 1.6), and nothing cited backs nothing.
 */
const backedByWork = (strength: string | null) => strength === 'strong' || strength === 'medium';

const backedCounts = (role: RoleEvidence) => {
  const top = role.ranked.slice(0, TOP);
  return role.competencies.map((c) => {
    const unbacked = top
      .filter((row) => !row.cells.some((cell) => cell.competencyId === c.id && backedByWork(cell.strength)))
      .map((row) => row.candidateId);
    return { competency: c, of: top.length, backed: top.length - unbacked.length, unbacked };
  });
};

/** The cells and backed cells over every role's top `TOP`; a role nobody is ranked on yet counts no cells. */
export function coverageCounts(roles: readonly RoleEvidence[]): CoverageCounts {
  const counted = roles.filter((role) => role.ranked.length > 0);
  const all = counted.flatMap(backedCounts);
  return {
    roles: counted.length,
    cells: all.reduce((sum, c) => sum + c.of, 0),
    backed: all.reduce((sum, c) => sum + c.backed, 0),
  };
}

/** A job's own coverage in whole percent, for the Active jobs table; null while nobody is ranked. */
export function roleCoveragePercent(role: RoleEvidence): number | null {
  const { cells, backed } = coverageCounts([role]);
  return cells === 0 ? null : Math.round((backed / cells) * 100);
}

/**
 * The thin competencies of roles with someone ranked, fewest backed first, then the heaviest. A competency backed for
 * everyone ranked (3 of 3 on a short ranking) is not thin: there is nobody to ask.
 */
export function thinCompetencies(roles: readonly RoleEvidence[]): ThinCompetency[] {
  return roles
    .filter((role) => role.ranked.length > 0)
    .flatMap((role) =>
      backedCounts(role)
        .filter((c) => c.backed <= THIN_MAX && c.unbacked.length > 0)
        .map(({ competency, backed, of, unbacked }) => ({
          jobId: role.jobId,
          jobTitle: role.jobTitle,
          competencyId: competency.id,
          name: competency.name,
          weightPercent: competency.weightPercent,
          backed,
          of,
          unbacked,
        })),
    )
    .toSorted((a, b) => a.backed - b.backed || b.weightPercent - a.weightPercent);
}
