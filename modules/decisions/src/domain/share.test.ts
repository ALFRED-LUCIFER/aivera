import { describe, expect, it } from 'vitest';
import { carriesRawFileOrContact, hasDuplicateEmail, reminderDue, shareExpiry, shareState, undoable } from './share.ts';

// AIV-P2-013 domain rules. Synthetic cast only.
const NOW = new Date('2026-11-17T08:00:00.000Z');

describe('shareState', () => {
  const expiresAt = shareExpiry(NOW, 14);

  it('expires after the workspace setting in days', () => {
    expect(expiresAt.toISOString()).toBe('2026-12-01T08:00:00.000Z');
    expect(shareState({ expiresAt, revokedAt: null }, NOW)).toBe('active');
    expect(shareState({ expiresAt, revokedAt: null }, expiresAt)).toBe('expired');
  });

  it('a revoked link reads revoked, expired or not', () => {
    expect(shareState({ expiresAt, revokedAt: NOW }, NOW)).toBe('revoked');
    expect(shareState({ expiresAt, revokedAt: NOW }, expiresAt)).toBe('revoked');
  });
});

describe('carriesRawFileOrContact', () => {
  const view = {
    name: 'Round 2 shortlist: Senior AI Engineer',
    preparedAt: NOW,
    members: [{ candidateId: '0190d4a2-0000-7000-9000-000000000020', name: 'Sara Al Qahtani', backedScore: 68 }],
  };

  it('passes summaries, scores, ids and dates', () => {
    expect(carriesRawFileOrContact(view)).toBe(false);
  });

  it("passes a decided pack's view: each decision, who recorded it and when, never the reason (AIV-P1-218)", () => {
    const decided = {
      ...view,
      decided: { by: 'Ayesha Perera', at: NOW },
      members: view.members.map((m) => ({ ...m, decision: 'advance' })),
    };
    expect(carriesRawFileOrContact(decided)).toBe(false);
  });

  it.each([
    ['a Blob URL', 'https://stcredalentdev.blob.core.windows.net/cv/sara.pdf'],
    ['a SAS query', 'https://files.credalent.example/cv.pdf?sv=2024-11-04&sig=abc'],
    ['an email', 'sara.alqahtani@example.com'],
    ['a phone number', '+971 50 123 4567'],
  ])('refuses %s anywhere in the view', (_what, value) => {
    expect(carriesRawFileOrContact({ ...view, cv: value })).toBe(true);
  });
});

describe('hasDuplicateEmail (AIV-P1-218)', () => {
  it('finds an address listed twice, ignoring case and spaces', () => {
    expect(hasDuplicateEmail(['cpo.payments@example.com', 'panel.lead@example.com'])).toBe(false);
    expect(hasDuplicateEmail(['cpo.payments@example.com', ' CPO.Payments@example.com'])).toBe(true);
  });
});

// AIV-P1-268: "Undo send" and the one automatic reminder.
describe('undoable', () => {
  const sharedAt = new Date('2026-12-05T07:20:00.000Z');
  it('for 30 seconds after the send, while not revoked', () => {
    expect(undoable({ sharedAt, revokedAt: null }, new Date('2026-12-05T07:20:10.000Z'))).toBe(true);
    expect(undoable({ sharedAt, revokedAt: null }, new Date('2026-12-05T07:20:30.000Z'))).toBe(false);
    expect(undoable({ sharedAt, revokedAt: sharedAt }, new Date('2026-12-05T07:20:10.000Z'))).toBe(false);
  });
});

describe('reminderDue', () => {
  const due = {
    remind: true,
    answerBy: '2026-12-08',
    respondedAt: null,
    revokedAt: null,
    expiresAt: new Date('2026-12-19T07:20:00.000Z'),
    reminderSentAt: null,
  };
  // Wed 9 Dec 00:10 in Asia/Dubai is still Tue 8 Dec 20:10 UTC: the day ends at the workspace's midnight.
  const wedEarly = new Date('2026-12-08T20:10:00.000Z');
  const tueLate = new Date('2026-12-08T19:50:00.000Z');

  it('once the answer-by day is over in the workspace time zone, not before', () => {
    expect(reminderDue(due, wedEarly, 'Asia/Dubai')).toBe(true);
    expect(reminderDue(due, tueLate, 'Asia/Dubai')).toBe(false);
    expect(reminderDue(due, wedEarly, 'UTC')).toBe(false);
  });

  it.each([
    ['the client answered', { respondedAt: tueLate }],
    ['the link was revoked', { revokedAt: tueLate }],
    ['the link expired', { expiresAt: tueLate }],
    ['it was reminded already', { reminderSentAt: wedEarly }],
    ['no reminder was asked for', { remind: false }],
    ['there is no answer-by day', { answerBy: null }],
  ])('never when %s', (_, change) => {
    expect(reminderDue({ ...due, ...change }, wedEarly, 'Asia/Dubai')).toBe(false);
  });
});
