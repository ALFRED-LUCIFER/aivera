import * as z from 'zod/mini';

// The ranking widget's view model (AIV-P1-238): the part of get_ranking's structured content it shows, parsed at the
// trust boundary (the host relays it through postMessage). The schema is narrower than the tool's output
// (features/mcp/domain/assessment.ts), which this bundle cannot import without the server's translations; a field the
// tool drops fails this parse, so the widget shows nothing rather than guess. zod/mini: the classic build would add 450 KB to
// the frame.

export const RANKING_URI = 'ui://credalent/ranking';

const citation = z.object({ kind: z.string(), label: z.string(), date: z.string(), link: z.url() });
const rank = z.int().check(z.positive());
const candidate = z.object({
  candidateId: z.string(),
  name: z.string(),
  rank,
  score: z.object({ backed: z.number(), upTo: z.number(), text: z.string() }),
  reason: z.nullable(z.object({ text: z.string(), claim: z.boolean(), citation: z.nullable(citation) })),
  gaps: z.array(z.string()),
  link: z.url(),
});
export const rankingContent = z.object({
  jobId: z.string(),
  basis: z.enum(['observed', 'not_yet_available']),
  total: z.int().check(z.nonnegative()),
  candidates: z.array(candidate),
  nextCursor: z.optional(z.string()),
  // While CVs are still being assessed (AIV-P1-246): counts only, observed.
  progress: z.optional(z.object({ stillAssessing: z.int(), received: z.int() })),
});

export type RankingContent = z.output<typeof rankingContent>;
export type RankedCandidate = z.output<typeof candidate>;

/**
 * What the widget shows: every candidate received so far, in rank order, where the next page starts, and how many CVs
 * are still being assessed (the ranking will still change).
 */
export type RankingView = {
  jobId: string;
  basis: 'observed' | 'not-available';
  total: number;
  rows: RankedCandidate[];
  nextCursor: string | null;
  progress: { stillAssessing: number; received: number } | null;
};

/** A tool result's structured content as a first page, or null when it is not get_ranking's. */
export function firstPage(structuredContent: unknown): RankingView | null {
  const parsed = rankingContent.safeParse(structuredContent);
  if (!parsed.success) return null;
  const { jobId, basis, total, candidates, nextCursor, progress } = parsed.data;
  return {
    jobId,
    basis: basis === 'observed' ? 'observed' : 'not-available',
    total,
    rows: candidates,
    nextCursor: nextCursor ?? null,
    progress: progress ?? null,
  };
}

/**
 * The next page appended (AGENTS.md 1.5: lower-ranked candidates stay in view, none is dropped or dimmed for a low
 * score). A page for another job, or one that does not parse, leaves the view as it was.
 */
export function withNextPage(view: RankingView, structuredContent: unknown): RankingView {
  const next = firstPage(structuredContent);
  if (!next || next.jobId !== view.jobId) return view;
  const seen = new Set(view.rows.map((row) => row.candidateId));
  return {
    ...next,
    rows: [...view.rows, ...next.rows.filter((row) => !seen.has(row.candidateId))],
  };
}
