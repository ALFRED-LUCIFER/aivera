import { describe, expect, it } from 'vitest';
import { closeJobSchema } from './closeJob.ts';

const JOB = '0190d4a2-0000-7000-8000-000000000003';

describe('Close or reopen a job: the reason (AIV-P1-206)', () => {
  it('is required, trimmed, and at most 500 characters', () => {
    expect(closeJobSchema.safeParse({ jobId: JOB, reopen: false, reason: ' Position filled ' })).toMatchObject({
      success: true,
      data: { reason: 'Position filled' },
    });
    expect(closeJobSchema.safeParse({ jobId: JOB, reopen: false, reason: '   ' }).success).toBe(false);
    expect(closeJobSchema.safeParse({ jobId: JOB, reopen: true, reason: 'x'.repeat(500) }).success).toBe(true);
    expect(closeJobSchema.safeParse({ jobId: JOB, reopen: true, reason: 'x'.repeat(501) }).success).toBe(false);
  });
});
