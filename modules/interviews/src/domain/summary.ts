// A pasted meeting summary or call transcript and what it proposes (AIV-P1-115, AIV-P2-097). Pure: the model only says
// what the text shows for a competency; these rules decide what fills the scorecard draft, which the interviewer edits
// and submits: only the submit scores (AGENTS.md 1.5).
import { z } from 'zod';
import { NOTE_MAX, type DraftCompetency, type Rating, type ScorecardDraft } from './scorecard.ts';
import { clock, type ProposalNote } from './transcript.ts';

/** An hour-long call's transcript fits; the same as `MAX_SOURCE_CHARS` of `@credalent/ai`, which reads it. */
export const SUMMARY_MAX_CHARS = 60_000;

/** Plain text, 1 to 60,000 characters once trimmed. The messages are `InterviewError` codes. */
export const summaryTextSchema = z.string().trim().min(1, 'summary_empty').max(SUMMARY_MAX_CHARS, 'summary_too_long');

/** What the summary shows for a competency: the scorecard's ratings, and `not_mentioned` when it says nothing. */
export const FINDINGS = ['not_mentioned', 'not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown'] as const;
export type Finding = (typeof FINDINGS)[number];

/**
 * `analysing` until the worker stores the proposals (`proposed`), `waiting` while the workspace's daily AI budget is
 * spent, `failed` when the model's answer was rejected twice or the model is unavailable, `refused` when Azure's content
 * filter refused the text (AIV-P1-136); then a person fills the scorecard draft from it (`filled`, AIV-P2-097) or
 * declines, once. `applied` is a summary applied straight to the assessment before AIV-P2-097: no longer written.
 */
export const SUMMARY_STATUSES = [
  'analysing',
  'waiting',
  'failed',
  'refused',
  'proposed',
  'applied',
  'filled',
  'declined',
] as const;
export type SummaryStatus = (typeof SUMMARY_STATUSES)[number];

/** `applied`: taken into the scorecard draft (or, before AIV-P2-097, applied to the assessment). */
export const PROPOSAL_STATUSES = ['proposed', 'applied', 'declined'] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export type ProposedStrength = 'claim' | 'medium';

// SAFETY: the same scale as the scorecard, and Strongly shown is capped at Medium: a summary is the interviewer's
// word, not inspected work, so nothing it says ("verified by his former manager") proposes Strong (AGENTS.md 1.6).
const PROPOSED: Record<Finding, ProposedStrength | null> = {
  not_mentioned: null,
  not_shown: 'claim',
  partly_shown: null,
  clearly_shown: 'medium',
  strongly_shown: 'medium',
};

/** The strength a finding proposes: Claim only, Medium, or null for no change. */
export const proposedStrength = (finding: Finding): ProposedStrength | null => PROPOSED[finding];

/** A finding that lowers the evidence: Not shown proposes Claim only (AIV-P1-138). */
export const lowersEvidence = (finding: Finding) => PROPOSED[finding] === 'claim';

/**
 * Ticked when the proposals first show: a finding the summary covers, for a competency the interviewer has not rated in
 * the draft yet (`rated`), that does not lower the evidence.
 */
// SAFETY: a lowering finding waits for a person to include it: the model may read silence as "not shown", and silence
// is a gap to close, never a reason to lower (AGENTS.md 1.6). Decided on the finding, not the model's text. And the
// interviewer's own rating is never replaced unless they tick it.
export const includedByDefault = (p: { finding: Finding }, rated: boolean) =>
  p.finding !== 'not_mentioned' && !lowersEvidence(p.finding) && !rated;

/** The scorecard rating a finding fills in: the same scale; null when the summary does not cover the competency. */
export const ratingOf = (finding: Finding): Rating | null => (finding === 'not_mentioned' ? null : finding);

/**
 * The note a filled competency starts with: the summary's own words, quoted, within `NOTE_MAX`; from a stored
 * transcript, after the line's time ("14:17 · “I built a 200-question set”", AIV-P2-101).
 */
export const fillNote = (excerpt: string, atMs: number | null = null) => {
  const time = atMs === null ? '' : `${clock(atMs)} · `;
  const room = NOTE_MAX - time.length - 2;
  return `${time}“${excerpt.length <= room ? excerpt : `${excerpt.slice(0, room - 1)}…`}”`;
};

/**
 * The stored draft with `fills` written in: each filled competency's rating and note replaced, its questions and marks
 * kept, every other competency and the recommendation as they were. A competency with no stored entry starts empty.
 */
export function fillDraft(
  competencyIds: readonly string[],
  stored: ScorecardDraft | null,
  fills: readonly { competencyId: string; rating: Rating; note: string }[],
): ScorecardDraft {
  return {
    competencies: competencyIds.map((competencyId): DraftCompetency => {
      const saved = stored?.competencies.find((c) => c.competencyId === competencyId) ?? {
        competencyId,
        rating: null,
        note: '',
        questions: [],
      };
      const fill = fills.find((f) => f.competencyId === competencyId);
      return fill ? { ...saved, rating: fill.rating, note: fill.note } : saved;
    }),
    recommendation: stored?.recommendation ?? null,
  };
}

export type MeetingSummary = {
  id: string;
  workspaceId: string;
  interviewId: string;
  /** The member who pasted it: a workspace member is named by their user id. */
  authorUserId: string;
  /** The pasted text; null for a stored transcript's analysis, which reads `transcriptId`'s lines (AIV-P2-101). */
  text: string | null;
  transcriptId: string | null;
  status: SummaryStatus;
  /** The summary holds text aimed at an AI or a reviewer: "Unusual content in this summary". It changes nothing. */
  unusual: boolean;
  /** The prompt the proposals came from; null until analysed. */
  promptVersion: string | null;
  createdAt: Date;
};

export type Proposal = {
  competencyId: string;
  finding: Finding;
  /** The summary's own words the finding rests on, and where they are in it; null when `not_mentioned`. */
  excerpt: string | null;
  excerptStart: number | null;
  excerptEnd: number | null;
  /** The model's reason, at most 40 words; null when `not_mentioned`. */
  reason: string | null;
  /** A stored transcript's excerpt: its line's offset into the call; null otherwise. */
  excerptAtMs: number | null;
  /** Why a stored transcript's finding fills nothing (AIV-P2-101); null otherwise. */
  note: ProposalNote | null;
  proposedStrength: ProposedStrength | null;
  status: ProposalStatus;
};

type Span = { start: number; end: number };

/** One finding of the model's checked answer: the competency by its id, and its excerpt as a span of the summary. */
export type SummaryFinding = {
  competencyId: string;
  finding: Exclude<Finding, 'not_mentioned'>;
  reason: string;
  excerpt: Span & { quote: string };
  /** A stored transcript's excerpt: its line's offset into the call. */
  atMs?: number;
};

/**
 * One proposal per competency the interview tests, in the interview's order. A competency the answer leaves out is
 * `not_mentioned` ("not covered in the summary · stays a gap"); so is one whose excerpt lies in text aimed at the AI
 * (`unusual`), so an instruction in the summary proposes nothing. A finding for any other competency is dropped.
 */
export function toProposals(
  competencyIds: readonly string[],
  findings: readonly SummaryFinding[],
  unusual: readonly Span[],
  /** Competencies whose transcript finding was dropped, and why (AIV-P2-101). */
  notes: ReadonlyMap<string, ProposalNote> = new Map(),
): Proposal[] {
  return competencyIds.map((competencyId) => {
    const found = findings.find((f) => f.competencyId === competencyId);
    const aimedAtAi = found && unusual.some((u) => found.excerpt.start < u.end && found.excerpt.end > u.start);
    if (!found || aimedAtAi)
      return {
        competencyId,
        finding: 'not_mentioned',
        excerpt: null,
        excerptStart: null,
        excerptEnd: null,
        reason: null,
        excerptAtMs: null,
        note: notes.get(competencyId) ?? null,
        proposedStrength: null,
        status: 'proposed',
      };
    return {
      competencyId,
      finding: found.finding,
      excerpt: found.excerpt.quote,
      excerptStart: found.excerpt.start,
      excerptEnd: found.excerpt.end,
      reason: found.reason,
      excerptAtMs: found.atMs ?? null,
      note: null,
      proposedStrength: proposedStrength(found.finding),
      status: 'proposed',
    };
  });
}

/**
 * How long an analysis may run: well past the worker's last delivery (10 deliveries, at most 30 s apart) and the
 * model's own retry. A summary still `analysing` after it was dead-lettered.
 */
export const ANALYSIS_BOUND_MS = 15 * 60_000;

/**
 * The status a person sees and acts on: `failed` for a summary left `analysing` past the bound, so the page stops
 * asking and a new summary may be pasted.
 */
// shortcut: a dead-lettered analysis reads failed only after the bound, and a `waiting` summary whose next-day run is
// dead-lettered stays waiting; the bound starts at paste time, so a queue backlog longer than it shows "could not be
// analysed" until the analysis lands. Mark the summary failed on the consumer's last delivery when it offers that hook.
export const shownStatus = (summary: Pick<MeetingSummary, 'status' | 'createdAt'>, now: Date): SummaryStatus =>
  summary.status === 'analysing' && now.getTime() - summary.createdAt.getTime() > ANALYSIS_BOUND_MS
    ? 'failed'
    : summary.status;

/** 00:05 UTC on the day after `now`: when work held back by the daily AI budget runs again (AIV-P1-089). */
export const budgetResetAt = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 5));
