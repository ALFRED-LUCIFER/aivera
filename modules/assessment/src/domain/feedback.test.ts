import { describe, expect, it } from 'vitest';
import { feedbackInput, proposalSubjectId, questionSubjectId, REASON_CODES } from './feedback.ts';

// AIV-P1-126: the reason codes and the verdict rules, before anything is read or written.
const RESULT = '0190d4a2-0000-7000-8000-0000000000b1';
const COMPETENCY = '0190d4a2-0000-7000-8000-0000000000c1';
const withVerdict = (verdict: string, reasonCode?: string) =>
  feedbackInput.safeParse({ subjectKind: 'explanation', subjectId: RESULT, verdict, reasonCode }).success;
const withSubject = (subjectKind: string, subjectId: string) =>
  feedbackInput.safeParse({ subjectKind, subjectId, verdict: 'helpful' }).success;

describe('Recruiter feedback on AI output: the input rules', () => {
  it('lists the nine reason codes the pilot records, and no free text', () => {
    expect(REASON_CODES).toEqual([
      'wrong_evidence_cited',
      'missed_evidence',
      'claim_treated_as_evidence',
      'evidence_undervalued',
      'wrong_competency',
      'not_relevant_to_job',
      'unclear',
      'factually_wrong',
      'other',
    ]);
    expect(
      feedbackInput.safeParse({ subjectKind: 'ranking', subjectId: RESULT, verdict: 'helpful', comment: 'x' }).success,
    ).toBe(false);
  });

  // SAFETY: mutation check: removed the reason refine -> this test failed
  it('needs a reason for "not helpful" and "corrected", and takes none with "helpful"', () => {
    const parse = withVerdict;
    expect(parse('corrected')).toBe(false);
    expect(parse('not_helpful')).toBe(false);
    expect(parse('helpful', 'unclear')).toBe(false);
    expect(parse('corrected', 'claim_treated_as_evidence')).toBe(true);
    expect(parse('not_helpful', 'not_relevant_to_job')).toBe(true);
    expect(parse('helpful')).toBe(true);
    expect(parse('corrected', 'made_up')).toBe(false);
  });

  it("takes a subject id only in its kind's shape", () => {
    const parse = withSubject;
    expect(parse('ranking', RESULT)).toBe(true);
    expect(parse('suggested_question', questionSubjectId(RESULT, COMPETENCY, 1))).toBe(true);
    expect(parse('proposed_change', proposalSubjectId(RESULT, COMPETENCY))).toBe(true);
    expect(parse('ranking', questionSubjectId(RESULT, COMPETENCY, 1))).toBe(false);
    expect(parse('suggested_question', RESULT)).toBe(false);
    expect(parse('proposed_change', `${RESULT}:Daniel Novak`)).toBe(false);
  });
});
