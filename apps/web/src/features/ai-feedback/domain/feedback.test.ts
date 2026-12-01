import {
  proposalSubjectId as moduleProposalId,
  questionSubjectId as moduleQuestionId,
  REASON_CODES as MODULE_REASONS,
  SUBJECT_KINDS as MODULE_KINDS,
  VERDICTS as MODULE_VERDICTS,
} from '@credalent/assessment';
import { describe, expect, it } from 'vitest';
import { proposalSubjectId, questionSubjectId, REASON_CODES, SUBJECT_KINDS, VERDICTS } from './feedback.ts';

describe('the AI feedback lists and subject ids (AIV-P1-126)', () => {
  it("are the assessment module's, in its order", () => {
    expect(REASON_CODES).toEqual(MODULE_REASONS);
    expect(SUBJECT_KINDS).toEqual(MODULE_KINDS);
    expect(VERDICTS).toEqual(MODULE_VERDICTS);
    expect(questionSubjectId('r', 'c', 2)).toBe(moduleQuestionId('r', 'c', 2));
    expect(proposalSubjectId('s', 'c')).toBe(moduleProposalId('s', 'c'));
  });
});
