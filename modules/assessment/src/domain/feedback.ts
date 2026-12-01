// A person's verdict on one AI output (AIV-P1-126): helpful, not helpful or corrected, with a reason code from a fixed
// list. Pure. No free text, so no candidate words can enter; nothing that scores or ranks reads it (AGENTS.md 1.5).
import { z } from 'zod';

/** What was rated: the rank line, the ranking explanation, one suggested question, one proposed rating change. */
export const SUBJECT_KINDS = ['ranking', 'explanation', 'suggested_question', 'proposed_change'] as const;
export type SubjectKind = (typeof SUBJECT_KINDS)[number];

export const VERDICTS = ['helpful', 'not_helpful', 'corrected'] as const;
export type Verdict = (typeof VERDICTS)[number];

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
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

// The rank line and the explanation are the snapshot's (`assessment.result` id); a suggested question is its
// snapshot, competency and place in that competency's list; a proposal is its meeting summary and competency.
const SUBJECT_ID: Record<SubjectKind, RegExp> = {
  ranking: new RegExp(`^${UUID}$`),
  explanation: new RegExp(`^${UUID}$`),
  suggested_question: new RegExp(`^${UUID}:${UUID}:\\d$`),
  proposed_change: new RegExp(`^${UUID}:${UUID}$`),
};

/** A suggested question's subject id: its snapshot, its competency and its place (from 0) in that competency's list. */
export const questionSubjectId = (resultId: string, competencyId: string, index: number) =>
  `${resultId}:${competencyId}:${index}`;
/** A proposed rating change's subject id: the meeting summary and the competency it proposes for. */
export const proposalSubjectId = (summaryId: string, competencyId: string) => `${summaryId}:${competencyId}`;

/**
 * `recordAiFeedback`'s input. A reason is required for "not helpful" and "corrected" and refused for "helpful", as the
 * table's check constraint does. The subject id must have its kind's shape.
 */
export const feedbackInput = z
  .strictObject({
    subjectKind: z.enum(SUBJECT_KINDS),
    subjectId: z.string().toLowerCase().max(120),
    verdict: z.enum(VERDICTS),
    reasonCode: z.enum(REASON_CODES).nullish(),
  })
  .refine((v) => SUBJECT_ID[v.subjectKind].test(v.subjectId), { path: ['subjectId'], message: 'subject_id' })
  .refine((v) => (v.verdict === 'helpful') === !v.reasonCode, { path: ['reasonCode'], message: 'reason_code' })
  .transform((v) => ({ ...v, reasonCode: v.reasonCode ?? null }));
export type FeedbackInput = z.input<typeof feedbackInput>;
