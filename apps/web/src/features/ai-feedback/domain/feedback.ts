import type { ReasonCode, SubjectKind, Verdict } from '@credalent/assessment';
import { z } from 'zod';

// AIV-P1-126: a member's verdict on one AI output, as the page sends it. Pure. The rules (a reason with "not helpful"
// and "corrected", the subject in the workspace and job, who may) are the assessment module's; it checks them again.

// The assessment module's lists, copied so no server code reaches the browser (feedback.test.ts keeps them equal).
export const SUBJECT_KINDS = [
  'ranking',
  'explanation',
  'suggested_question',
  'proposed_change',
] as const satisfies readonly SubjectKind[];
export const VERDICTS = ['helpful', 'not_helpful', 'corrected'] as const satisfies readonly Verdict[];
export const REASON_CODES = [
  'wrong_evidence_cited',
  'missed_evidence',
  'claim_treated_as_evidence',
  'evidence_undervalued',
  'wrong_competency',
  'not_relevant_to_job',
  'unclear',
  'factually_wrong',
  'other',
] as const satisfies readonly ReasonCode[];

/** What the action takes: opaque ids and codes only, no free text (AGENTS.md 1.2). */
export const feedbackSchema = z.strictObject({
  subjectKind: z.enum(SUBJECT_KINDS),
  subjectId: z.string().min(1).max(120),
  verdict: z.enum(VERDICTS),
  reasonCode: z.enum(REASON_CODES).nullish(),
});

export type FeedbackResult = { ok: true } | { ok: false; error: 'invalid' | 'failed' };

/** One AI output a member may rate: its kind and subject id (the module's `questionSubjectId`, `proposalSubjectId`). */
export type FeedbackTarget = { subjectKind: SubjectKind; subjectId: string };

/** A suggested question's subject id: its snapshot, competency and place in that competency's list. */
export const questionSubjectId = (resultId: string, competencyId: string, index: number) =>
  `${resultId}:${competencyId}:${index}`;
/** A meeting-summary proposal's subject id: the summary and the competency. */
export const proposalSubjectId = (summaryId: string, competencyId: string) => `${summaryId}:${competencyId}`;

export type AskedVerdict = Exclude<Verdict, 'helpful'>;

/** The controls beside one AI output, built by the controller hook; the component only renders it. */
export type FeedbackView = {
  kind: SubjectKind;
  /** "Not helpful" or "Correct…" asks for a reason before anything is sent; null while neither is open. */
  asking: AskedVerdict | null;
  reason: ReasonCode | '';
  pending: boolean;
  /** A verdict was recorded in this view: "Thanks. This is recorded…". */
  recorded: boolean;
  failed: boolean;
  onHelpful: () => void;
  onAsk: (verdict: AskedVerdict) => void;
  onReasonChange: (reason: ReasonCode | '') => void;
  onSend: () => void;
};
