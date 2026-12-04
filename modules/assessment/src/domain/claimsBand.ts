// Tied bands of the "up to" score for candidates whose backed score is 0 (AIV-P1-244, AIV-P1-160 option A, ADR-006
// point 8). #658 measured how far the bound moves when the same CV is read again: 0 to 8 points on 8-competency
// rubrics and up to 20 on 3 or 4 (observed, `evidence.mapToCompetency@6`, 10 runs per case). An exact order inside
// that spread claims more than the model can repeat. A re-measurement changes this file only.

/** The measurement date; midday UTC so it reads 4 Dec in every workspace time zone. */
export const CLAIMS_BAND_MEASURED = new Date('2026-12-04T12:00:00.000Z');

/** Rubrics with this many competencies or more moved within 10 points; smaller ones within 20. */
const WIDE_RUBRIC = 6;

/** A claims-only candidate's band: `from`–`to` of the "up to" score, `width` points wide, and when it was measured. */
export type ClaimsBand = { from: number; to: number; width: number; measured: Date };

export const claimsBandWidth = (competencyCount: number) => (competencyCount >= WIDE_RUBRIC ? 10 : 20);

/** The band holding `upTo`; the top band closes at 100 (90–100 for width 10, 80–100 for width 20). */
export function claimsBand(upTo: number, competencyCount: number): ClaimsBand {
  const width = claimsBandWidth(competencyCount);
  const from = Math.min(Math.floor(upTo / width) * width, 100 - width);
  return { from, to: from === 100 - width ? 100 : from + width - 1, width, measured: CLAIMS_BAND_MEASURED };
}
