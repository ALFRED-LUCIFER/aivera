import type { CompetencyResult } from '@credalent/assessment';
import type { EvidenceItemView } from '@credalent/evidence';

// "Against what the job needs" (AIV-P1-044): each competency's proven and claimed level against the level the job
// needs. Pure. The verdict of one row ("Above the needed level", "1 short, claimed") is the shared NeedVsProvenBar's
// (@credalent/ui); this file shapes the rows and counts them.

export type NeedRow = {
  competencyId: string;
  name: string;
  proven: number;
  claimed: number;
  needed: number;
  /**
   * Whether any work was looked at for the competency (AIV-P1-257): something backs the proven level, or an item
   * linked to it is more than the candidate's word, whether or not the result cites it (work shown at level 0 and a
   * contradicted item are cited nowhere). False reads "Not inspected yet" on the profile, never "N short". Absent where
   * the evidence was not read (the decision pack), which keeps today's wording.
   */
  inspected?: boolean;
};

/** Provenances that are only the candidate's word, as the evidence module holds them (its `UNPROVEN`). */
const WORD_ONLY: readonly EvidenceItemView['provenance'][] = ['claim', 'awaiting-defence'];

/**
 * One row per competency of the stored assessment, heaviest first (the order of "Competency by competency"). `names`
 * are the approved rubric's competency names by id; a competency it does not name gets no row. `evidence` is the
 * candidate's items, whose provenance decides `inspected`; the decision pack passes none, so its rows carry none.
 */
export const needRows = (
  results: readonly CompetencyResult[],
  names: ReadonlyMap<string, string>,
  evidence?: readonly Pick<EvidenceItemView, 'provenance' | 'competencies'>[],
): NeedRow[] =>
  results
    .toSorted((a, b) => b.weightPercent - a.weightPercent)
    .flatMap((r) => {
      const name = names.get(r.competencyId);
      return name === undefined
        ? []
        : {
            competencyId: r.competencyId,
            name,
            proven: r.proven.level,
            claimed: r.claimedLevel,
            needed: r.levelNeeded,
            // SAFETY: only a row with nothing but the candidate's word is "not inspected". Work that was looked at
            // stays a shortfall even when the result cites it nowhere: an item linked at level 0, or a contradicted
            // one, is in neither `proven.itemIds` nor `claimItemIds` (AGENTS.md 1.6).
            ...(evidence && {
              inspected:
                r.proven.itemIds.length > 0 ||
                evidence.some(
                  (i) =>
                    !WORD_ONLY.includes(i.provenance) &&
                    i.competencies.some((link) => link.competencyId === r.competencyId),
                ),
            }),
          };
    });

/**
 * "At the needed level on 4 of 6 competencies" and the footnote's "The two gaps would close if their claims hold". A
 * claim counts zero toward meeting the need (AGENTS.md 1.6): a gap only "would close" when the claimed level reaches it.
 */
export function needSummary(rows: readonly NeedRow[]): { meets: number; gaps: number; closing: number } {
  const gaps = rows.filter((r) => r.proven < r.needed);
  return {
    meets: rows.length - gaps.length,
    gaps: gaps.length,
    closing: gaps.filter((r) => r.claimed >= r.needed).length,
  };
}

/**
 * The radar's geometry, as the Candidate artboard draws it (level 5 at 110 from the centre), in a 540 by 360 box: 20
 * taller than the artboard's, so a label of three lines stays inside it (AIV-P1-172).
 */
export const RADAR = { width: 540, height: 360, cx: 270, cy: 180, r: 110, levels: 5 } as const;

/** Characters of a competency name one line of an axis label has room for beside the radar, at the label's 13 px. */
export const LABEL_LINE = 18;

/** Lines an axis label may take: three hold the rubric's names whole ("LLM system deployment and reliability"). */
const LABEL_LINES = 3;

const cut = (line: string) => (line.length > LABEL_LINE ? `${line.slice(0, LABEL_LINE - 1).trimEnd()}…` : line);

/**
 * An axis label as up to three lines of at most `LABEL_LINE` characters, broken between words, so the whole label
 * stays inside the chart's box (AIV-P1-165 §11, AIV-P1-172). Only a name too long for three lines, or one word longer
 * than a line, ends in "…": the label's own title and accessible name, the rows beside the radar and its text
 * equivalent carry every name in full.
 */
export function radarLabel(name: string): string[] {
  const lines: string[] = [];
  for (const word of name.trim().split(/\s+/)) {
    const last = lines.at(-1);
    if (last !== undefined && `${last} ${word}`.length <= LABEL_LINE) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  const kept = lines.slice(0, LABEL_LINES - 1);
  const rest = lines.slice(LABEL_LINES - 1).join(' ');
  return [...kept, ...(rest ? [rest] : [])].map(cut);
}

/**
 * The claimed outline's level on each axis: never below the proven level, so it is one closed shape that never lies
 * inside the proven one (AIV-P1-172), whatever the stored claimed level is.
 */
export const claimedLevels = (rows: readonly NeedRow[]) => rows.map((row) => Math.max(row.proven, row.claimed));

const round = (v: number) => Math.round(v * 10) / 10;

/** The point on axis `i` of `n` at `distance` from the centre; axis 0 points up and the axes run clockwise. */
export function radarPoint(i: number, n: number, distance: number): [x: number, y: number] {
  const angle = (2 * Math.PI * i) / n;
  return [round(RADAR.cx + distance * Math.sin(angle)), round(RADAR.cy - distance * Math.cos(angle))];
}

/** The SVG `points` of the shape that joins one level per axis: "270,60 365.3,115 …". */
export const radarShape = (levels: readonly number[]): string =>
  levels.map((level, i) => radarPoint(i, levels.length, (level / RADAR.levels) * RADAR.r).join(',')).join(' ');
