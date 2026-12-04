import { describe, expect, it } from 'vitest';
import { cvView } from './cvStatus.ts';

// AIV-P1-167: a mapping the content filter refused has its own state and never a retry.
const JOB = { jobId: 'job-1', rubricApproved: true };
const parsed = { sourceId: 's1', fileId: null, status: 'parsed' as const };

describe('cvView: a refused mapping', () => {
  // SAFETY: mutation check: offered the mapping retry for notAssessedRefused (`state === 'couldNotAssess' ||
  // state === 'notAssessedRefused'`) -> this test failed (retry was the mapping target)
  it.each([true, false])(
    'is notAssessedRefused with no retry, whether or not the member may retry (%s)',
    (mayRetry) => {
      expect(cvView({ candidateId: 'p1', cv: parsed, mappingFailed: 'refused' }, JOB, mayRetry)).toEqual({
        state: 'notAssessedRefused',
        retry: null,
      });
    },
  );

  it('wins over the parse status, as a failed mapping does', () => {
    expect(cvView({ candidateId: 'p1', cv: null, mappingFailed: 'refused' }, JOB, true).state).toBe(
      'notAssessedRefused',
    );
  });

  it('leaves a failed mapping "could not assess", with its retry for a member who may retry', () => {
    expect(cvView({ candidateId: 'p1', cv: parsed, mappingFailed: 'failed' }, JOB, true)).toEqual({
      state: 'couldNotAssess',
      retry: { kind: 'mapping', candidateId: 'p1', jobId: 'job-1' },
    });
    expect(cvView({ candidateId: 'p1', cv: parsed, mappingFailed: 'failed' }, JOB, false).retry).toBeNull();
  });
});
