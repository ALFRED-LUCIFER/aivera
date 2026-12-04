// Tied bands of the "up to" score for candidates whose backed score is 0 (AIV-P1-244, AIV-P1-160 option A, ADR-006
// point 8). #658 measured how far the bound moves when the same CV is read again: 0 to 8 points on 8-competency
// rubrics (10 runs each) and up to 20 on 2 to 4 (5 runs each; observed, `evidence.mapToCompetency@6`). An exact order
// inside that spread claims more than the model can repeat. A re-measurement changes this file only.
// shortcut: no 5- to 7-competency rubric was measured, so their widths are extrapolated; re-measure when one exists.

/** The measurement date; midday UTC so it reads 4 Dec in the UAE and KSA. */
export const CLAIMS_BAND_MEASURED = new Date('2026-12-04T12:00:00.000Z');

/** Rubrics with this many competencies or more moved within 10 points; smaller ones within 20. */
const WIDE_RUBRIC = 6;

/** A claims-only candidate's band: `from`–`to` of the "up to" score, `width` points wide, and when it was measured. */
export type ClaimsBand = { from: number; to: number; width: number; measured: Date };

const claimsBandWidth = (competencyCount: number) => (competencyCount >= WIDE_RUBRIC ? 10 : 20);

/** The band holding `upTo`; the top band closes at 100 (90–100 for width 10, 80–100 for width 20). */
export function claimsBand(upTo: number, competencyCount: number): ClaimsBand {
  const width = claimsBandWidth(competencyCount);
  const from = Math.min(Math.floor(upTo / width) * width, 100 - width);
  return { from, to: from === 100 - width ? 100 : from + width - 1, width, measured: CLAIMS_BAND_MEASURED };
}
