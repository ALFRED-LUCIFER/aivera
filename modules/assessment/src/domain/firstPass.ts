// The first pass on a new application (AIV-P1-020): how many of the job's must-haves inspectable evidence backs, and a
// suggested next step. It orders a recruiter's attention; it rejects, advances and contacts nobody (AGENTS.md 1.5).
// Pure: the worker reads the evidence and the application, and stores what this returns.
import { counts, type EvidenceLink, type RubricCompetency } from './assess.ts';

/** The must-haves a first pass shows: the job's mandatory competencies, heaviest first. */
const MUST_HAVES_SHOWN = 3;

/** "Worth your time today": first passes with at least this many must-haves backed, at most `cap` of them. */
const WORTH_YOUR_TIME = { minBacked: 2, cap: 20 } as const;

export const NEXT_STEPS = ['assess_fully', 'request_evidence', 'request_work_sample', 'check_before_acting'] as const;
export type NextStep = (typeof NEXT_STEPS)[number];

/** The catalogue's QA pack: its jobs are asked for automation code (`nextStep`). */
export const QA_PACK = 'qa_test_automation';

/**
 * "What it rests on": the model's line with each citation's evidence item, exact quote and offsets in the excerpt, and
 * `claim` when it cites CV text only (the client's citation contract sets it); the fixed "CV only. Every must-have rests
 * on a claim." (`cv_only`, no model call); or null when no line could be written ("Summary not available yet").
 */
export type RestsOn =
  | {
      source: 'ai';
      text: string;
      claim: boolean;
      citations: { itemId: string; quote: string; start: number; end: number }[];
    }
  | { source: 'cv_only' }
  | null;

/**
 * One must-have: `backed` with the items that back it, `claim` with the items that only state it, or `none` with no
 * item at all. A claim counts zero (AGENTS.md 1.6): it is never backed.
 */
export type MustHave = { competencyId: string; status: 'backed' | 'claim' | 'none'; itemIds: string[] };

/**
 * Backs a must-have: Medium or Strong work that counts in the backed score (`counts`: submitted or independently
 * corroborated, never a claim, contradicted or awaiting defence) and shows a level above 0. Supporting never backs one.
 */
export const backs = (link: EvidenceLink) => link.strength !== 'supporting' && counts(link) && link.level > 0;

/**
 * The job's mandatory competencies, heaviest first (equal weights in rubric order), at most `MUST_HAVES_SHOWN`, each
 * with what it rests on.
 */
export function mustHaves(competencies: readonly RubricCompetency[], links: readonly EvidenceLink[]): MustHave[] {
  return competencies
    .filter((c) => c.type === 'mandatory')
    .toSorted((a, b) => b.weightPercent - a.weightPercent)
    .slice(0, MUST_HAVES_SHOWN)
    .map((c) => {
      const own = links.filter((l) => l.competencyId === c.id);
      const backing = own.filter(backs);
      if (backing.length > 0) return { competencyId: c.id, status: 'backed', itemIds: backing.map((l) => l.itemId) };
      // A contradicted item states nothing that could still hold, as in `assess`.
      const claims = own.filter((l) => l.provenance !== 'contradictory');
      return { competencyId: c.id, status: claims.length > 0 ? 'claim' : 'none', itemIds: claims.map((l) => l.itemId) };
    });
}

export const backedCount = (must: readonly MustHave[]) => must.filter((m) => m.status === 'backed').length;

/**
 * The suggested next step, first rule that holds: already submitted to a client, check before acting; a QA job with no
 * automation code to inspect, request a work sample; at least two shown must-haves backed (all, when fewer are shown), assess fully;
 * otherwise request the evidence. Advice for a person: nothing acts on it.
 */
// Owner decision needed: the ticket's prose says "all must-haves backed → Assess fully", but its scenarios give Sneha
// Iyer (2 of 3) "Assess fully"; the scenarios win, so one claim left still assesses fully.
export function nextStep(input: {
  mustHaves: readonly MustHave[];
  alreadySubmitted: boolean;
  qaJob: boolean;
  automationCode: boolean;
}): NextStep {
  if (input.alreadySubmitted) return 'check_before_acting';
  if (input.qaJob && !input.automationCode) return 'request_work_sample';
  const backed = backedCount(input.mustHaves);
  // A rubric with no mandatory competency backs nothing: thin evidence is a gap to close, never "Assess fully".
  return backed > 0 && backed >= Math.min(WORTH_YOUR_TIME.minBacked, input.mustHaves.length)
    ? 'assess_fully'
    : 'request_evidence';
}

/** "Worth your time today": at least two must-haves backed, the most backed first (ties keep their order), at most 20. */
export const worthYourTime = <T extends { backed: number }>(rows: readonly T[]): T[] =>
  rows
    .filter((r) => r.backed >= WORTH_YOUR_TIME.minBacked)
    .toSorted((a, b) => b.backed - a.backed)
    .slice(0, WORTH_YOUR_TIME.cap);
