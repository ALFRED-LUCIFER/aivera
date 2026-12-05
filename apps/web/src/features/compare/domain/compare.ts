import type { ExplanationStatement } from '@credalent/assessment';
import { z } from 'zod';
import type { CandidateRow, PackChoice } from '@/features/ranking/domain/ranking.ts';
import {
  scored,
  strongestPerSkill,
  suggestion,
  verifiedPercent,
  type Suggestion,
} from '@/features/ranking/domain/simple.ts';

// The comparison page (AIV-P1-047, Simple mode AIV-P1-265): the candidates a recruiter ticked on the ranking, side by
// side on the job's skills. Pure. The browser takes this file's types and limits; nothing here reads or changes a score.

/**
 * A comparison holds 2 to 10 candidates (owner decision 26 Nov 2026: any number the recruiter ticks, not the ticket's
 * 2 or 3). The upper limit bounds the page's reads and the trade-offs prompt; it is `MAX_COMPARED` of
 * `@credalent/assessment`, repeated here because the browser cannot import the module (compare.test.ts holds them equal).
 */
export const MIN_COMPARE = 2;
export const MAX_COMPARE = 10;

/** The comparison's address: the job and the candidates' opaque person ids, as the profile is addressed (AGENTS.md 1.2). */
export const compareHref = (jobId: string, personIds: readonly string[]) =>
  `/app/jobs/${jobId}/compare?ids=${personIds.join(',')}`;

// Bounded before it is split: the address bar is a trust boundary (AGENTS.md 3.7).
const idsParam = z
  .string()
  .max(2_000)
  .transform((value) => [...new Set(value.split(',').filter(Boolean))])
  .pipe(z.array(z.uuid()).max(50));

/** The page's `ids` value as distinct person ids in the order given; none when absent, null when it is not a list of ids. */
export const parseIds = (param: unknown): string[] | null =>
  param === undefined ? [] : (idsParam.safeParse(param).data ?? null);

/** What the browser may send to ask for the trade-offs: opaque ids only, checked again on the server. */
export const tradeoffsInput = z.object({
  jobId: z.uuid(),
  candidateIds: z.array(z.uuid()).min(MIN_COMPARE).max(MAX_COMPARE),
});

/** A compared candidate as the trade-offs name them. */
export type CompareColumn = {
  candidateId: string;
  /** Null only if the person record is gone. */
  name: string | null;
  /** Null until the candidate is scored on the approved rubric version. */
  score: { backed: number; upTo: number } | null;
};

export type CompareRow = { competencyId: string; name: string; weightPercent: number; needed: number };

type Base = {
  jobId: string;
  jobTitle: string;
  /** The ranking with these candidates still ticked. */ selectionHref: string;
};

/** The page as it is handed to the browser: plain data. */
export type CompareData =
  | (Base & { status: 'tooFew' })
  | (Base & { status: 'notOnJob' })
  | (Base & {
      status: 'ready';
      /** When the page was read: the printed hand-off's "Prepared" date. */
      preparedAt: Date;
      /** The approved rubric's skills, heaviest first; none until a rubric version is approved. */
      rows: CompareRow[];
      /** The compared candidates as the ranking's rows, in rank order (those not yet scored last). */
      candidates: CandidateRow[];
      /** The job's client, for "Send these 3 to Falcon Pay"; null without one or for a member who may not see it. */
      client: string | null;
      /**
       * The job's undecided packs, for a member who may add to a pack (admins and recruiters, decided on the server):
       * "Send these…" opens the ranking's add-to-pack preview. Null for anyone else.
       */
      packs: PackChoice[] | null;
    });

/**
 * "7 points separate the 3 candidates": the gap between the highest and lowest backed score of the scored candidates,
 * and whether open claims are large enough to change the order (a lower candidate's "up to" reaches the highest backed
 * score), whatever the gap's size. `partial` when someone compared is not scored yet: the trade-offs are then of the
 * scored ones only (AIV-P1-165 §10). Null with fewer than 2 scored: there is nothing to trade off.
 */
export function closingOf(
  columns: readonly Pick<CompareColumn, 'score'>[],
): { points: number; count: number; couldChange: boolean; partial: boolean } | null {
  const scores = columns.flatMap((c) => c.score ?? []);
  if (scores.length < MIN_COMPARE) return null;
  const top = Math.max(...scores.map((s) => s.backed));
  return {
    points: top - Math.min(...scores.map((s) => s.backed)),
    count: scores.length,
    couldChange: scores.some((s) => s.backed < top && s.upTo >= top),
    partial: scores.length !== columns.length,
  };
}

type Scored = ReturnType<typeof scored>[number];

/** Simple mode's computed lines (AIV-P1-265): never AI text, only what the compared figures say. */
export type Recommendations = {
  /** Each skill's ★: the person id strictly highest on its proven level, or null (a tie, or nothing proven). */
  strongest: Map<string, string | null>;
  /** "Priya Nair is the safest pick": "7 points ahead on match, and 72% of it is verified. Wins 4 of 11 skills." */
  safest: { row: Scored; ahead: number; verified: number; wins: number } | null;
  /** "Pick Daniel Novak if risk-based testing matters most": their heaviest ★ skill, at most two, in rank order. */
  picks: { row: Scored; skill: string; suggestion: Suggestion }[];
};

/** How many of the skills' ★ a candidate holds: "4 skills won". */
export const skillsWon = (strongest: Recommendations['strongest'], personId: string) =>
  [...strongest.values()].filter((id) => id === personId).length;

/**
 * The ★ per skill, the safest pick and the "pick if" lines. The safest pick is the one compared candidate with the
 * strictly highest match whose suggestion is Interview; a tie at the top, or a top match suggested anything else, names
 * nobody. Every other candidate holding a ★ gets a line naming their heaviest ★ skill. Match is the backed score and a
 * ★ the proven level, so a claim never wins a line (AGENTS.md 1.6).
 */
export function recommendations(candidates: readonly CandidateRow[], rows: readonly CompareRow[]): Recommendations {
  const strongest = new Map(rows.map((r) => [r.name, strongestPerSkill(candidates, r.name)]));
  const [first, second] = scored(candidates).toSorted((a, b) => b.score.backedScore - a.score.backedScore);
  const verified = first ? verifiedPercent(first.score) : null;
  // SAFETY: a tie at the top, or a top match not suggested for interview, names no safest pick.
  const safest =
    first &&
    second &&
    verified !== null &&
    first.score.backedScore > second.score.backedScore &&
    suggestion(first.score) === 'interview'
      ? {
          row: first,
          ahead: first.score.backedScore - second.score.backedScore,
          verified,
          wins: skillsWon(strongest, first.personId),
        }
      : null;
  const heaviest = rows.toSorted((a, b) => b.weightPercent - a.weightPercent);
  const picks = scored(candidates)
    .filter((row) => row !== safest?.row)
    .flatMap((row) => {
      const skill = heaviest.find((r) => strongest.get(r.name) === row.personId);
      return skill ? [{ row, skill: skill.name, suggestion: suggestion(row.score) }] : [];
    })
    .slice(0, 2);
  return { strongest, safest, picks };
}

/**
 * A skill's name inside a sentence: "Risk-based testing" reads "risk-based testing", while an initialism such as
 * "API and SQL" or "CI test runs" keeps its capitals.
 */
export const inSentence = (name: string) =>
  /^\p{Lu}\p{Ll}/u.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;

/** The trade-offs as the browser shows them: each candidate's statements with where each cited item is on their profile. */
export type TradeoffsView =
  | { status: 'unavailable' }
  | {
      status: 'written';
      candidates: {
        candidateId: string;
        name: string | null;
        /** Their evidence profile for this job, where a statement of the snapshot's facts is backed. */
        profileHref: string;
        statements: (Pick<ExplanationStatement, 'text'> & {
          /**
           * A fact of the snapshot, written as the rest of a sentence that begins with the candidate's name; otherwise
           * an excerpt of their cited work, whole, which its one citation repeats.
           */
          ofSnapshot: boolean;
          /** The cited work, linking to that item on the candidate's profile; none for a fact of the snapshot. */
          citations: { key: string; quote: string; label: string; href: string }[];
        })[];
      }[];
    };
