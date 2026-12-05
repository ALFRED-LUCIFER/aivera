import { CV_ROLE_LIMIT, CV_SKILL_LIMIT, type EvidenceItemView } from '@credalent/evidence';

// AIV-P1-256 (scope widened by the owner, 4 Dec 2026): facts a recruiter reads off a CV in seconds, which the score
// hides when nothing was inspected. Pure, and only from what CV parsing already stored: no new AI extraction, no
// grouping, no summary. They are CV statements, never verified, and touch no score, rank or stage (AGENTS.md 1.5, 1.6).
// The browser takes only this file's types.

export type CvFacts = {
  /** The positions the newest CV itself gives as current, in its own words, with their dates as the CV writes them. */
  current: { role: string; dates: string }[];
  /**
   * The first and last year the newest CV's positions name; `to` null when one runs to the present. Null unless every
   * position's dates give both ends (two four-digit years, or one and a present word): a range is stated, never a
   * count of years, and never an end the CV does not write.
   */
  span: { from: number; to: number | null } | null;
  /**
   * CV statements linked to no competency of this job. `lines` are the stored excerpts, for admins and recruiters;
   * null for a member who sees summaries only (AGENTS.md 1.9), who gets the count.
   */
  unscored: { count: number; lines: { id: string; text: string }[] | null };
};

type Item = Pick<EvidenceItemView, 'id' | 'sourceId' | 'excerpt' | 'limit' | 'competencies'> & {
  dateExcerpt?: string | null;
  source: Pick<EvidenceItemView['source'], 'kind' | 'capturedAt'>;
};

/** The words a CV ends a position's dates with when it is still held. Anything else is not read as current. */
const PRESENT = /\b(?:present|current|now|today|ongoing|to date)\b/i;
const yearsIn = (dates: string) => [...dates.matchAll(/\b(?:19|20)\d{2}\b/g)].map((m) => Number(m[0]));
const plain = (text: string) => text.replace(/\s+/g, ' ').trim().toLowerCase();
const written = (i: Item) => (i.dateExcerpt ? `${i.excerpt} · ${i.dateExcerpt}` : i.excerpt);
/** One of each line, by its words: a CV read twice stores a line twice. */
const once = (items: Item[]) => [...new Map(items.map((i) => [plain(written(i)), i])).values()];
/**
 * Whether a position's dates give both ends as the CV writes them: two four-digit years, or one and a present word.
 * "Mar 2021 – ", "Since 2021" and "2019-21" do not, so no end is read into them.
 */
const bothEnds = (dates: string) => yearsIn(dates).length >= (PRESENT.test(dates) ? 1 : 2);

/**
 * The CV facts of a candidate's `evidence` for one job (its links are that job's), or null when the CV gives none.
 * The career line reads the newest CV only: an older CV's "Present" is no longer the present. A statement is "not
 * scored" when it has no competency link and no linked CV item quotes it, in any of the candidate's CV files (the
 * mapping stores what it links as its own item, with the quoted words, under whichever CV it read them in). A
 * skills-list entry is a mention, not a statement.
 */
export function cvFacts(evidence: readonly Item[], seesLines: boolean): CvFacts | null {
  const cv = evidence.filter((i) => i.source.kind === 'cv');

  // SAFETY: only the newest CV says what is current; between CVs captured at the same time, the one stored last.
  const newest = cv.reduce<Item | undefined>(
    (last, i) => (last && last.source.capturedAt > i.source.capturedAt ? last : i),
    undefined,
  )?.sourceId;
  const roles = once(cv.filter((i) => i.sourceId === newest && i.limit === CV_ROLE_LIMIT));
  const current = roles.flatMap((i) =>
    i.dateExcerpt && PRESENT.test(i.dateExcerpt) ? [{ role: i.excerpt, dates: i.dateExcerpt }] : [],
  );
  const years = roles.flatMap((i) => yearsIn(i.dateExcerpt ?? ''));
  // SAFETY: a range is stated only when every position's dates give both ends; an end the CV does not write is never
  // filled in (AGENTS.md 1.6, 1.7).
  const span =
    roles.length > 0 && roles.every((i) => bothEnds(i.dateExcerpt ?? ''))
      ? { from: Math.min(...years), to: current.length > 0 ? null : Math.max(...years) }
      : null;

  const linked = cv.filter((i) => i.competencies.length > 0).map((i) => plain(i.excerpt));
  // SAFETY: a line the mapping quoted from any of the candidate's CV files is scored, so it is never listed as not.
  const quoted = (i: Item) => linked.some((text) => plain(i.excerpt).includes(text) || text.includes(plain(i.excerpt)));
  // SAFETY: a skills-list entry is never counted as a statement (AIV-P1-172).
  const unscored = once(cv.filter((i) => i.competencies.length === 0 && i.limit !== CV_SKILL_LIMIT && !quoted(i)));

  if (current.length === 0 && !span && unscored.length === 0) return null;
  return {
    current,
    span,
    unscored: {
      count: unscored.length,
      // SAFETY: the lines of the CV reach only a member who may open the candidate's files (AGENTS.md 1.9).
      lines: seesLines ? unscored.map((i) => ({ id: i.id, text: written(i) })) : null,
    },
  };
}
