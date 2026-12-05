import { describe, expect, it } from 'vitest';
import {
  inListOrder,
  parseView,
  rowAction,
  sameDay,
  startable,
  withNextRounds,
  withPanels,
  type InterviewRow,
} from './interviews.ts';

describe('rowAction (AIV-P2-002: action per status)', () => {
  it('an interview in progress opens its scorecard', () => {
    expect(rowAction({ id: 'i1', status: 'in_progress', dueDays: null })).toEqual({
      kind: 'openScorecard',
      href: '/app/interviews/i1',
    });
  });

  it('an overdue scorecard says how many days it is due', () => {
    expect(rowAction({ id: 'i1', status: 'scorecard_due', dueDays: 2 })).toEqual({
      kind: 'scorecardDue',
      days: 2,
      href: '/app/interviews/i1',
    });
  });

  it('a scheduled interview claims a guide only once one is stored (AIV-P2-003)', () => {
    expect(rowAction({ id: 'i1', status: 'scheduled', dueDays: null })).toEqual({ kind: 'noGuide' });
    expect(rowAction({ id: 'i1', status: 'scheduled', dueDays: null, guide: null })).toEqual({ kind: 'noGuide' });
    for (const guide of ['ready', 'no_gaps'] as const)
      expect(rowAction({ id: 'i1', status: 'scheduled', dueDays: null, guide })).toEqual({
        kind: 'guideReady',
        href: '/app/interviews/i1',
      });
    expect(rowAction({ id: 'i1', status: 'scheduled', dueDays: null, guide: 'failed' })).toEqual({
      kind: 'guideFailed',
      href: '/app/interviews/i1',
    });
  });

  it.each(['to_schedule', 'completed', 'cancelled'] as const)('%s offers nothing', (status) => {
    expect(rowAction({ id: 'i1', status, dueDays: null })).toBeNull();
  });
});

/** A completed row of the job "j1" (AIV-P2-096). */
const held = (over: Partial<InterviewRow>) =>
  ({
    id: 'i1',
    applicationId: 'a1',
    jobId: 'j1',
    round: 1,
    status: 'completed',
    nextRound: null,
    guide: null,
    ...over,
  }) as InterviewRow;

describe('withNextRounds (AIV-P2-096)', () => {
  it("offers the plan's next round by name, unless that round or a later one is planned, or the plan ends", () => {
    const plans = new Map([['j1', ['Screen', null, 'Panel']]]);
    const first = held({});
    const last = held({ id: 'i3', applicationId: 'a3', round: 3 });
    const planned = held({ id: 'i4', applicationId: 'a4' });
    const rows = [first, last, planned, held({ id: 'i5', applicationId: 'a4', round: 2, status: 'to_schedule' })];
    expect(withNextRounds([first, last, planned], rows, plans).map((r) => r.nextRound)).toEqual([
      { round: 2, name: null },
      null,
      null,
    ]);
    // No plan read (a member who cannot plan rounds): nothing is offered.
    expect(withNextRounds([first], [first], new Map())[0]?.nextRound).toBeNull();
  });
});

describe('withPanels (AIV-P1-281)', () => {
  it('a round of several interviewers reads "N of M scorecards in"; a round of one reads nothing', () => {
    const ayesha = held({ id: 'i1' });
    const huda = held({ id: 'i2' });
    const daniel = held({ id: 'i3', status: 'scheduled' });
    const alone = held({ id: 'i4', applicationId: 'a2' });
    const round2 = held({ id: 'i5', round: 2, status: 'scheduled' });
    const all = [ayesha, huda, daniel, alone, round2];
    expect(withPanels(all, all).map((r) => r.panel)).toEqual([
      { submitted: 2, of: 3 },
      { submitted: 2, of: 3 },
      { submitted: 2, of: 3 },
      null,
      null,
    ]);
    // Daniel marked not taking part: his cancelled interview is no longer listed, so the round is complete.
    expect(withPanels([ayesha], [ayesha, huda])[0]?.panel).toEqual({ submitted: 2, of: 2 });
  });
});

describe('inListOrder', () => {
  it('lists what is under way first, then coming, then overdue, then no time yet, each soonest first', () => {
    const rows = (['scorecard_due', 'scheduled', 'to_schedule', 'in_progress', 'scheduled'] as const).map(
      (status, i) => ({ id: `i${i}`, status }) as InterviewRow,
    );
    expect(inListOrder(rows).map((r) => r.id)).toEqual(['i3', 'i1', 'i4', 'i0', 'i2']);
  });
});

describe('sameDay', () => {
  it("compares the viewer's calendar day, not the UTC one", () => {
    // 22:30 UTC on 17 Nov is 02:30 on 18 Nov in Dubai.
    const lateUtc = new Date('2026-11-17T22:30:00Z');
    const noonDubai = new Date('2026-11-18T08:00:00Z');
    expect(sameDay(lateUtc, noonDubai, 'Asia/Dubai')).toBe(true);
    expect(sameDay(lateUtc, noonDubai, 'UTC')).toBe(false);
  });
});

describe('parseView', () => {
  it('is ongoing unless completed is asked for', () => {
    expect(parseView('completed')).toBe('completed');
    expect(parseView('"><script>')).toBe('ongoing');
    expect(parseView(null)).toBe('ongoing');
  });
});

describe('startable (AIV-P1-165 §12)', () => {
  it.each([
    ['to_schedule', null, false, true],
    ['scheduled', null, false, true],
    // Another member's interview: only a member who plans interviews may start it.
    ['scheduled', 'Lina Haddad', false, false],
    ['scheduled', 'Lina Haddad', true, true],
    // Started, due, completed or cancelled: there is nothing to start.
    ['in_progress', null, true, false],
    ['scorecard_due', null, true, false],
    ['completed', null, true, false],
    ['cancelled', null, true, false],
  ] as const)('%s, interviewer %s, plans interviews %s -> %s', (status, interviewer, canSchedule, expected) => {
    expect(startable({ status, interviewer }, canSchedule)).toBe(expected);
  });
});
