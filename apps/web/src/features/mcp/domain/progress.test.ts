import { describe, expect, it } from 'vitest';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { countProgress, getJobProgressResult } from './progress.ts';

// AIV-P1-246: the counting rules behind get_job_progress and the ranking's "still being assessed" line.
type Status = 'pending' | 'waiting' | 'parsed' | 'unreadable' | 'refused' | 'failed';
const cv = (status: Status | null, mappingFailed: 'failed' | 'refused' | null = null) => ({
  cv: status && { sourceId: 's', fileId: 'f', status },
  mappingFailed,
});

describe('countProgress', () => {
  it('pending and waiting are being read; waiting is also its own count', () => {
    const p = countProgress(3, [cv('pending'), cv('waiting'), cv('parsed')], 1, 0);
    expect(p).toMatchObject({ beingRead: 2, waiting: 1, stillAssessing: 2 });
  });

  it('a mapping that failed for good counts as failed, whatever the CV parse said, and once', () => {
    const p = countProgress(3, [cv('parsed', 'failed'), cv('failed'), cv('unreadable', 'refused')], 0, 0);
    expect(p).toMatchObject({ failed: 3, unreadable: 0, beingRead: 0, stillAssessing: 0 });
  });

  it('a CV refused by the content filter is read by a person, as an unreadable one', () => {
    expect(countProgress(2, [cv('refused'), cv('unreadable')], 0, 0)).toMatchObject({ unreadable: 2 });
  });

  it('an applicant with no CV yet is still being assessed, not being read', () => {
    expect(countProgress(1, [cv(null)], 0, 0)).toMatchObject({ beingRead: 0, stillAssessing: 1 });
  });

  it('still being assessed is never negative, even when a reassessed candidate is also counted failed', () => {
    expect(countProgress(2, [cv('parsed', 'failed'), cv('parsed')], 2, 0).stillAssessing).toBe(0);
  });

  it('passes the received, assessed and pending-read counts through', () => {
    expect(countProgress(12, [], 9, 3)).toMatchObject({ received: 12, assessed: 9, evidenceStillCollecting: 3 });
  });
});

describe('the progress sentence', () => {
  it('names the waiting ones as part of those still being assessed, never more of them', async () => {
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    // 3 waiting, but a reassessment counts one of them assessed too: 2 still being assessed.
    const p = countProgress(4, [cv('waiting'), cv('waiting'), cv('waiting'), cv('parsed')], 2, 0);
    expect(getJobProgressResult(t, 'https://app.credalent.example/app/jobs/j', p).summary).toBe(
      "4 CVs received: 2 assessed, 2 still being assessed (2 waiting for tomorrow's AI allowance).",
    );
  });
});
