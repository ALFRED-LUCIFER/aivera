import type { CandidateRow, CandidateScore, Skill } from './ranking.ts';
import { MAX_REQUEST } from './selection.ts';

// Simple mode's shared display rules (AIV-P1-263, owner decisions of 5 Dec 2026). Pure: they read only what the
// assessment computed. Match is the backed score, so a claim never orders, buckets or picks anyone (AGENTS.md 1.6), and a
// suggestion orders attention: it rejects, contacts and hides no one (1.5). Later Simple mode pages import these.

type Figures = Pick<CandidateScore, 'backedScore' | 'verifiedScore'>;

/** The match a candidate shows: the backed score. Never the "up to" bound. */
export const matchPercent = (score: Figures) => score.backedScore;

/** The share of the match independently corroborated; null ("not yet available") with nothing backed or no figure. */
export const verifiedPercent = ({ backedScore, verifiedScore }: Figures): number | null =>
  backedScore > 0 && verifiedScore !== null ? Math.round((100 * verifiedScore) / backedScore) : null;

export const SUGGESTIONS = ['interview', 'verifyFirst', 'maybe', 'moreEvidence'] as const;
export type Suggestion = (typeof SUGGESTIONS)[number];

// shortcut: thresholds proposed in AIV-P1-263 and owner-confirmable; move them to workspace settings if pilots differ.
const INTERVIEW = { match: 70, verified: 50 };
const VERIFY_FIRST = 60;
const MAYBE = 50;

/** The suggestion, in the ticket's order of checks, on the shown (rounded) verified share. */
export function suggestion(score: Figures): Suggestion {
  const match = matchPercent(score);
  const verified = verifiedPercent(score);
  // SAFETY: nothing here reads `upperBound`: a claim cannot move anyone into a better bucket.
  if (match === 0 || verified === null) return 'moreEvidence';
  if (match >= INTERVIEW.match && verified >= INTERVIEW.verified) return 'interview';
  if (match >= VERIFY_FIRST && verified < INTERVIEW.verified) return 'verifyFirst';
  if (match >= MAYBE) return 'maybe';
  return 'moreEvidence';
}

type Scored = CandidateRow & { score: CandidateScore };
export const scored = (rows: readonly CandidateRow[]): Scored[] => rows.filter((r): r is Scored => r.score !== null);

/** How many scored rows each suggestion has. */
export const suggestionCounts = (rows: readonly CandidateRow[]) =>
  Object.fromEntries(
    SUGGESTIONS.map((s) => [s, scored(rows).filter((r) => suggestion(r.score) === s).length]),
  ) as Record<Suggestion, number>;

/**
 * The top pick's person id: rank 1, only when its match is above 0 and strictly above rank 2's. A tie names nobody, as
 * "Strongest on paper" is said only of a candidate alone (AIV-P1-244).
 */
export function topPick(rows: readonly CandidateRow[]): string | null {
  const [first, second] = scored(rows);
  if (!first || first.score.backedScore === 0) return null;
  // SAFETY: a tie names no top pick.
  return !second || first.score.backedScore > second.score.backedScore ? first.personId : null;
}

/**
 * "Your top 3" (AIV-P1-277): the three highest ranked with a backed score above 0, in rank order. Empty while nobody
 * has one: a claims-only order is tied bands, not a top 3.
 */
export const topThree = (rows: readonly CandidateRow[]) =>
  // SAFETY: a claim never lifts a backed-0 candidate into the top 3 (AGENTS.md 1.6).
  scored(rows)
    .filter((r) => r.score.backedScore > 0)
    .slice(0, 3);

/**
 * Who "No top 3 yet"'s Request evidence asks (AIV-P1-277): the first candidates with nothing backed, in rank order, as
 * many as one request preview takes. shortcut: at most MAX_REQUEST at a time; asking everyone at once is AIV-P2-119.
 */
export const firstUnbacked = (rows: readonly CandidateRow[]) =>
  scored(rows)
    .filter((r) => r.score.backedScore === 0)
    .slice(0, MAX_REQUEST);

/** The one candidate with the strictly highest proven level on the skill; a tie, or nothing proven, names nobody. */
export function strongestPerSkill(rows: readonly CandidateRow[], skill: string): string | null {
  const levels = scored(rows).map((r) => ({
    id: r.personId,
    proven: r.score.skills.find((s) => s.name === skill)?.proven ?? 0,
  }));
  const best = Math.max(0, ...levels.map((l) => l.proven));
  const at = levels.filter((l) => l.proven === best);
  return best > 0 && at.length === 1 ? (at[0]?.id ?? null) : null;
}

export type Strength = { name: string; source: 'proven' | 'cv' };

/**
 * Up to two strengths: the heaviest skills at or above the job's need, "proven" when backed, "from the CV" when only a
 * claim reaches it (it counts zero in the match, AGENTS.md 1.6).
 */
export const strengths = (skills: readonly Skill[]): Strength[] =>
  skills
    .filter((s) => s.proven >= s.levelNeeded || s.claimed >= s.levelNeeded)
    .toSorted((a, b) => b.weightPercent - a.weightPercent)
    .slice(0, 2)
    .map((s) => ({ name: s.name, source: s.proven >= s.levelNeeded ? 'proven' : 'cv' }));

/**
 * The gap a card names: the heaviest skill proven below the job's need. Never one at or above it, even when a claim
 * above the proven level makes it worth asking about in interview (AGENTS.md 1.6).
 */
export const gap = (skills: readonly Skill[]) =>
  skills.filter((s) => s.proven < s.levelNeeded).toSorted((a, b) => b.weightPercent - a.weightPercent)[0]?.name ?? null;

/** "Best at": the skill proven highest, the heavier on a tie; null with nothing proven. */
export const bestAt = (skills: readonly Skill[]) =>
  skills.filter((s) => s.proven > 0).toSorted((a, b) => b.proven - a.proven || b.weightPercent - a.weightPercent)[0]
    ?.name ?? null;
