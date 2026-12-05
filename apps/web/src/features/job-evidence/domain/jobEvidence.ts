import type { OpenRequestStatus, Strength } from '@credalent/evidence';
import { MAX_REQUEST } from '@/features/ranking/domain/selection.ts';

// A job's evidence by competency (AIV-P1-105): plain data for the page and the rules its footer states. Pure. Nothing
// here reads or changes a score: the strength words come from assessment's `evidenceByCompetency`.

/** "Thinnest column … of the top 10": the ranked rows the rule reads. */
export const TOP = 10;

/** One competency of the approved rubric: "LLM systems in production needs 4". */
export type EvidenceColumn = { competencyId: string; name: string; needed: number };

/** Where the candidate's open evidence request stands; `none` with no open request ("Not requested yet" or "Not needed"). */
export type RequestLine =
  { status: 'none' } | { status: Exclude<OpenRequestStatus['status'], 'closed'>; sentAt: string | null };

/**
 * One ranked candidate, in ranking order: a strength word per competency id (null: nothing cited), and the request
 * line, absent for a member who may not read requests (hiring owners, `candidate.create`).
 */
export type EvidenceRow = {
  personId: string;
  name: string | null;
  cells: Record<string, Strength | null>;
  /** A backed score of 0: nothing inspected backs any competency yet (AIV-P1-278). */
  nothingBacked: boolean;
  /** Every mandatory competency is proven at its need: only then is a request "Not needed" (AIV-P1-278). */
  needsMet: boolean;
  request?: RequestLine;
};

/** The page as it is handed to the browser. */
export type JobEvidenceData =
  | { status: 'awaitingRubric'; jobId: string }
  | {
      status: 'ready';
      jobId: string;
      /** The job's title, which each request's message names; null when the job could not be read. */
      jobTitle: string | null;
      columns: EvidenceColumn[];
      rows: EvidenceRow[];
      requests: boolean;
    };

/** The matrix as its component draws it: the first rows until "Show all N", and the footer's rule over every row. */
export type EvidenceMatrixView = Extract<JobEvidenceData, { status: 'ready' }> & {
  total: number;
  thinnest: ReturnType<typeof thinnestColumn>;
  /** Ten or more ranked: "Ready for the next step". */
  topReady: boolean;
  /** Candidates with nothing backed, of every row: "Next: request evidence from N" (AIV-P1-278). */
  unbacked: number;
  onShowAll: () => void;
};

/** Heaviest first, then the higher level needed, as the artboard orders the columns. */
export const columnOrder = (a: { weightPercent: number; levelNeeded: number }, b: typeof a) =>
  b.weightPercent - a.weightPercent || b.levelNeeded - a.levelNeeded;

/**
 * Backed: Supporting or better from work someone can inspect. A claim counts zero (AGENTS.md 1.6), and so does a
 * competency with nothing cited.
 */
const backed = (strength: Strength | null | undefined) =>
  strength === 'strong' || strength === 'medium' || strength === 'supporting';

/**
 * The column backed for the fewest of the top `TOP` rows, with that count and how many rows it read; the first such
 * column (the heaviest) on a tie. Null with no rows or no columns.
 */
export function thinnestColumn(columns: readonly EvidenceColumn[], rows: readonly EvidenceRow[]) {
  const top = rows.slice(0, TOP);
  if (top.length === 0) return null;
  let thinnest: { column: EvidenceColumn; backed: number } | null = null;
  for (const column of columns) {
    const count = top.filter((row) => backed(row.cells[column.competencyId])).length;
    if (!thinnest || count < thinnest.backed) thinnest = { column, backed: count };
  }
  return thinnest && { ...thinnest, top: top.length };
}

/** The candidate's request line from the job's open requests: the send time as ISO, for the viewer's time zone. */
export function requestLine(requests: readonly OpenRequestStatus[], candidateId: string): RequestLine {
  const open = requests.find((r) => r.candidateId === candidateId && r.status !== 'closed');
  if (!open || open.status === 'closed') return { status: 'none' };
  return { status: open.status, sentAt: open.sentAt?.toISOString() ?? null };
}

/**
 * "Request evidence from N" (AIV-P1-107): the candidates whose request is "Draft ready", in rank order. shortcut: at most
 * MAX_REQUEST, as the ranking's bulk request, since each draft may wait on the model; the rest stay "Draft ready" for
 * the next press. Lift it with the controller's one-batch drafting.
 */
export const draftReady = (rows: readonly EvidenceRow[]) =>
  rows.filter((row) => row.request?.status === 'draft').slice(0, MAX_REQUEST);

/** The candidates with nothing backed, in rank order: the next step is to ask them for evidence (AIV-P1-278). */
export const nothingBacked = (rows: readonly EvidenceRow[]) => rows.filter((row) => row.nothingBacked);

/** A row with no open request: "Not needed" only when every mandatory competency meets its need, never before. */
export const noRequestKey = (row: Pick<EvidenceRow, 'needsMet'>) => (row.needsMet ? 'notNeeded' : 'notRequested');
