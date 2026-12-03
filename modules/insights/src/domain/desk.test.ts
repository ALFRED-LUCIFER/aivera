import { describe, expect, it } from 'vitest';
import {
  ageInDays,
  DEADLINE_NEAR_DAYS,
  EVIDENCE_SLOW_DAYS,
  monthlyTarget,
  oldestFirst,
  paceOf,
  type PaceInput,
} from './desk.ts';

const TZ = 'Asia/Dubai';
const now = new Date('2026-11-18T08:00:00Z'); // Tuesday 18 November, 12:00 in Dubai
const today = '2026-11-18';

describe('ageInDays (AIV-P2-017)', () => {
  it('counts calendar days in the workspace time zone: today is 0', () => {
    expect(ageInDays(new Date('2026-11-15T09:00:00Z'), now, TZ)).toBe(3);
    expect(ageInDays(new Date('2026-11-17T19:59:00Z'), now, TZ)).toBe(1); // 23:59 on the 17th in Dubai
    expect(ageInDays(new Date('2026-11-17T20:00:00Z'), now, TZ)).toBe(0); // 00:00 on the 18th in Dubai
    expect(ageInDays(new Date('2026-11-18T10:00:00Z'), now, TZ)).toBe(0); // later today: still Today
  });
});

describe('oldestFirst (AIV-P2-017)', () => {
  it('orders by waiting time, then by job title', () => {
    const items = [
      { id: 'triage', since: new Date('2026-11-18T06:00:00Z'), job: 'Senior AI Engineer' },
      { id: 'pack', since: new Date('2026-11-17T06:00:00Z'), job: 'Senior AI Engineer' },
      { id: 'rubric', since: new Date('2026-11-15T06:00:00Z'), job: 'Senior Product Designer' },
      { id: 'scorecard', since: new Date('2026-11-18T06:00:00Z'), job: 'QA Automation Engineer' },
    ];
    expect(oldestFirst(items).map((i) => i.id)).toEqual(['rubric', 'pack', 'scorecard', 'triage']);
  });
});

const job = (over: Partial<PaceInput>): PaceInput => ({
  stage: 'collecting_evidence',
  rubricApproved: true,
  daysInStage: 1,
  openRequests: 0,
  deadline: '2026-11-25',
  ...over,
});

describe('paceOf (AIV-P2-018)', () => {
  // The ticket's five rows on 18 November.
  it.each([
    [
      'Senior AI Engineer',
      job({ stage: 'round_1', daysInStage: 4, openRequests: 1, deadline: today }),
      { pace: 'on_track' },
    ],
    [
      'Senior Product Manager, Payments',
      job({ stage: 'round_1', daysInStage: 6, deadline: '2026-11-21' }),
      { pace: 'on_track' },
    ],
    [
      'QA Automation Engineer',
      job({ daysInStage: 5, openRequests: 5, deadline: '2026-11-25' }),
      { pace: 'at_risk', reason: 'evidence_slow' },
    ],
    [
      'Staff Backend Engineer',
      job({ daysInStage: 8, openRequests: 6, deadline: '2026-11-20' }),
      { pace: 'at_risk', reason: 'requests_open', count: 6 },
    ],
    [
      'Senior Product Designer',
      job({ stage: 'defining_rubric', rubricApproved: false, daysInStage: 3, deadline: null }),
      { pace: 'blocked', reason: 'rubric_not_approved' },
    ],
  ])('%s', (_title, input, pace) => {
    expect(paceOf(input, today)).toEqual(pace);
  });

  // SAFETY: mutation check: EVIDENCE_SLOW_DAYS 5 -> 6 -> "QA Automation Engineer" and "evidence slow from…" failed;
  // DEADLINE_NEAR_DAYS 3 -> 2 -> "requests open within…" failed; dropped the rubric check -> "Senior Product Designer",
  // "a job with no deadline…" and "pace updates…" failed
  it('evidence slow from EVIDENCE_SLOW_DAYS in stage, not a day before', () => {
    expect(EVIDENCE_SLOW_DAYS).toBe(5);
    expect(paceOf(job({ daysInStage: 4 }), today)).toEqual({ pace: 'on_track' });
    expect(paceOf(job({ daysInStage: 5 }), today)).toEqual({ pace: 'at_risk', reason: 'evidence_slow' });
  });

  it('requests open within DEADLINE_NEAR_DAYS of the deadline, past it too; none open is not this risk', () => {
    expect(DEADLINE_NEAR_DAYS).toBe(3);
    expect(paceOf(job({ openRequests: 2, deadline: '2026-11-21' }), today)).toEqual({
      pace: 'at_risk',
      reason: 'requests_open',
      count: 2,
    });
    expect(paceOf(job({ openRequests: 2, deadline: '2026-11-22' }), today)).toEqual({ pace: 'on_track' });
    expect(paceOf(job({ openRequests: 2, deadline: '2026-11-10' }), today)).toMatchObject({ reason: 'requests_open' });
    expect(paceOf(job({ openRequests: 0, deadline: '2026-11-19' }), today)).toEqual({ pace: 'on_track' });
  });

  it('evidence rules apply only while collecting evidence', () => {
    expect(paceOf(job({ stage: 'decision', daysInStage: 9, openRequests: 3, deadline: today }), today)).toEqual({
      pace: 'on_track',
    });
  });

  it('a job with no deadline is not judged, unless its rubric blocks it', () => {
    expect(paceOf(job({ deadline: null, daysInStage: 20, openRequests: 9 }), today)).toEqual({ pace: 'no_deadline' });
    expect(paceOf(job({ stage: 'round_1', rubricApproved: false }), today)).toEqual({
      pace: 'blocked',
      reason: 'rubric_not_approved',
    });
  });

  it('pace updates when the blocker clears', () => {
    const blocked = job({ stage: 'defining_rubric', rubricApproved: false });
    expect(paceOf(blocked, today).pace).toBe('blocked');
    expect(paceOf({ ...blocked, stage: 'collecting_evidence', rubricApproved: true }, today).pace).not.toBe('blocked');
  });
});

describe('monthlyTarget (AIV-P2-016)', () => {
  // SAFETY: mutation check: gave `likely` the basis 'observed' -> this test failed
  it('separates the observed closes from the projection, with the days left', () => {
    expect(monthlyTarget(15, { closedThisMonth: 0, likely: 2, open: 5 }, today)).toEqual({
      set: true,
      target: 15,
      month: 11,
      closed: { basis: 'observed', value: 0 },
      likely: { basis: 'projection', value: 2, sample: { n: 2, of: 5 } },
      daysLeft: 12,
    });
  });

  it('no target means no figure', () => {
    expect(monthlyTarget(0, { closedThisMonth: 3, likely: 2, open: 5 }, today)).toEqual({ set: false });
  });

  it('counts the days left to the end of a short month and on its last day', () => {
    expect(monthlyTarget(4, { closedThisMonth: 0, likely: 0, open: 0 }, '2027-02-01')).toMatchObject({ daysLeft: 27 });
    expect(monthlyTarget(4, { closedThisMonth: 0, likely: 0, open: 0 }, '2026-11-30')).toMatchObject({ daysLeft: 0 });
  });
});
