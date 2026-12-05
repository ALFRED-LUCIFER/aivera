// The scoring core (AIV-P1-030): mapped evidence and an approved rubric in, the backed score, the claim range and a
// level per competency out. Pure and deterministic: no clock, no I/O, the same input always gives the same result.
// AGENTS.md 1.6: a claim counts zero in the backed score; it may only widen the "up to N if claims hold" range.
import type { Provenance, Strength } from '@credalent/evidence';

export type Level = 0 | 1 | 2 | 3 | 4 | 5;

/** A competency of the approved rubric version, by the jobs module's opaque id. Weights total 100. */
export type RubricCompetency = {
  id: string;
  weightPercent: number;
  levelNeeded: number;
  type: 'mandatory' | 'desirable';
};

export type RubricInput = { versionId: string; competencies: readonly RubricCompetency[] };

/**
 * One evidence item linked to one competency, with the level the item shows for it (0–5). Only these fields reach the
 * score: anything else about an item or its source (an "Unusual content in this source" note, the excerpt, the
 * candidate) is not an input, so it cannot act on the candidate (AGENTS.md 1.5).
 */
export type EvidenceLink = {
  itemId: string;
  competencyId: string;
  level: number;
  strength: Strength;
  provenance: Provenance;
};

/**
 * A proven level above 0 always cites at least one item: the type makes an uncited level impossible. An id is an
 * evidence item's or, after an interview-based change (AIV-P1-117), an interview's (`assessment.interview_change.source_id`).
 */
// shortcut: the score history (AIV-P1-046) reads interview changes from the audit log, but an evidence card still cannot
// tell an interview id from an item id or show the change's limit ("the interviewer's word, not inspected work"); add
// that read when the cards cite interviews.
export type Proven = { level: 0; itemIds: [] } | { level: Exclude<Level, 0>; itemIds: [string, ...string[]] };

export type CompetencyResult = {
  competencyId: string;
  weightPercent: number;
  levelNeeded: number;
  mandatory: boolean;
  proven: Proven;
  /** The level if every claim holds; never below the proven level. */
  claimedLevel: Level;
  /** Items that count only toward the claimed level: claims and unconfirmed signals. Contradicted items count nowhere. */
  claimItemIds: string[];
  /**
   * The proven level that independently corroborated items alone reach (AIV-P1-263): `submitted` work proves a level
   * but is never verified (AGENTS.md 1.6). Absent on results stored before it, which then have no verified score.
   */
  verifiedLevel?: Level;
};

export type Confidence = 'High' | 'Medium' | 'Low';

export type Assessment = {
  rubricVersionId: string;
  /** 0–100: the weighted share of the level the job needs that proven levels reach; 100 meets every need. */
  backedScore: number;
  /** 0–100: the same formula with claimed levels ("up to N if claims hold"). */
  upperBound: number;
  /** Competencies whose proven level reaches the level the job needs ("meets the need on X of N"). */
  meetsNeed: number;
  competencyCount: number;
  /** Mandatory competencies proven below the job's need: evidence to request, never a reason to reject. */
  missingCritical: string[];
  confidence: Confidence;
  competencies: CompetencyResult[];
};

const PROVEN_PROVENANCES: readonly Provenance[] = ['corroborated', 'submitted'];

/**
 * Proven: Strong or Medium real work that is not a claim, contradicted or awaiting defence; Supporting only when
 * independently corroborated. Claim-only items never count.
 */
export function counts(link: Pick<EvidenceLink, 'strength' | 'provenance'>): boolean {
  if (link.strength === 'supporting') return link.provenance === 'corroborated';
  return (link.strength === 'strong' || link.strength === 'medium') && PROVEN_PROVENANCES.includes(link.provenance);
}

/** Confidence from the share of the rubric's weight proven by Strong evidence. */
export function confidenceFor(strongShare: number): Confidence {
  if (strongShare >= 0.6) return 'High';
  if (strongShare >= 0.3) return 'Medium';
  return 'Low';
}

const toLevel = (n: number): Level => {
  if (!Number.isInteger(n) || n < 0 || n > 5) throw new RangeError('An evidence level is a whole number from 0 to 5');
  return n as Level;
};

type Weighted = Pick<CompetencyResult, 'weightPercent' | 'levelNeeded'>;

/**
 * What a level adds to a score, in sixtieths of a point: the weight times the share of the level the job needs that
 * `level` reaches, never more than the weight (owner decision, 5 Dec 2026). Work above the need adds nothing here; it
 * breaks ties in the ranking (`uncappedScore`). Sixtieths (every need, 1 to 5, divides 60) keep the sum exact.
 */
export function sixtieths(c: Weighted, level: number): number {
  if (!Number.isInteger(c.levelNeeded) || c.levelNeeded < 1 || c.levelNeeded > 5)
    throw new RangeError('The level a job needs is a whole number from 1 to 5');
  return c.weightPercent * Math.min(level, c.levelNeeded) * (60 / c.levelNeeded);
}

const score = <C extends Weighted>(competencies: readonly C[], levelOf: (c: C) => number) =>
  Math.round(competencies.reduce((sum, c) => sum + sixtieths(c, levelOf(c)), 0) / 60);

/**
 * The backed score before 5 Dec 2026, Σ weight × proven level ÷ 5, unrounded: it counts work above the need, so the
 * ranking uses it to order candidates the capped score ties. Never shown as a score.
 */
export const uncappedScore = (a: Pick<Assessment, 'competencies'>): number =>
  a.competencies.reduce((sum, c) => sum + c.weightPercent * c.proven.level, 0) / 5;

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The two scores of a result's competencies: what `assess` stores, and what a stored result is checked against. */
export const scoresOf = ({ competencies }: Pick<Assessment, 'competencies'>) => ({
  backedScore: score(competencies, (c) => c.proven.level),
  upperBound: score(competencies, (c) => c.claimedLevel),
});

/** Assesses one candidate against one approved rubric version. Links to competencies outside it are ignored. */
export function assess(rubric: RubricInput, links: readonly EvidenceLink[]): Assessment {
  const competencies = rubric.competencies.map((c): CompetencyResult => {
    const own = links.filter((l) => l.competencyId === c.id);
    const proven = own.filter(counts);
    const provenLevel = Math.max(0, ...proven.map((l) => toLevel(l.level))) as Level;
    // SAFETY: only a counted, corroborated link is verified; a submitted or claimed one never is.
    const verifiedLevel = Math.max(
      0,
      ...proven.filter((l) => l.provenance === 'corroborated').map((l) => toLevel(l.level)),
    ) as Level;
    // Highest level first, so the first item is the one that sets the proven level (the ranking's reason line cites it).
    const cited = proven
      .filter((l) => l.level > 0)
      .toSorted((a, b) => toLevel(b.level) - toLevel(a.level) || byText(a.itemId, b.itemId))
      .map((l) => l.itemId);
    // A contradicted item is not a claim that could hold: a second source said otherwise, so it widens nothing.
    const claims = own.filter((l) => !counts(l) && l.provenance !== 'contradictory');
    const claimedLevel = Math.max(provenLevel, ...claims.map((l) => toLevel(l.level))) as Level;
    const [first, ...rest] = cited;
    return {
      competencyId: c.id,
      weightPercent: c.weightPercent,
      levelNeeded: c.levelNeeded,
      mandatory: c.type === 'mandatory',
      proven:
        provenLevel === 0 || first === undefined
          ? { level: 0, itemIds: [] }
          : { level: provenLevel, itemIds: [first, ...rest] },
      claimedLevel,
      claimItemIds: claims
        .toSorted((a, b) => toLevel(b.level) - toLevel(a.level) || byText(a.itemId, b.itemId))
        .map((l) => l.itemId),
      verifiedLevel,
    };
  });

  // A competency's weight is Strong-backed only when a Strong item reaches its proven level, not a weaker one beside it.
  const strongWeight = competencies
    .filter(
      (c) =>
        c.proven.level > 0 &&
        links.some(
          (l) =>
            l.competencyId === c.competencyId && l.strength === 'strong' && counts(l) && l.level === c.proven.level,
        ),
    )
    .reduce((sum, c) => sum + c.weightPercent, 0);
  const totalWeight = competencies.reduce((sum, c) => sum + c.weightPercent, 0);

  return {
    rubricVersionId: rubric.versionId,
    ...scoresOf({ competencies }),
    meetsNeed: competencies.filter((c) => c.proven.level >= c.levelNeeded).length,
    competencyCount: competencies.length,
    missingCritical: competencies
      .filter((c) => c.mandatory && c.proven.level < c.levelNeeded)
      .map((c) => c.competencyId),
    confidence: confidenceFor(totalWeight === 0 ? 0 : strongWeight / totalWeight),
    competencies,
  };
}

/**
 * 0–100: the backed-score formula over verified levels (AIV-P1-263), so it never exceeds the backed score. Null for a
 * result stored before verified levels were kept: "not yet available", never a made-up figure (AGENTS.md 1.7).
 */
export function verifiedScore(a: Pick<Assessment, 'competencies'>): number | null {
  const levels = a.competencies.map((c) => c.verifiedLevel);
  // An empty result (no rubric competency) has no figure either: never a made-up 0.
  if (levels.length === 0 || levels.some((l) => l === undefined)) return null;
  return score(a.competencies, (c) => c.verifiedLevel ?? 0);
}

/** The result without verified levels, to compare a fresh assessment with a result stored before they were kept. */
export const withoutVerified = (a: Assessment): Assessment => ({
  ...a,
  competencies: a.competencies.map((c) => {
    const { verifiedLevel: _, ...rest } = c;
    return rest;
  }),
});
