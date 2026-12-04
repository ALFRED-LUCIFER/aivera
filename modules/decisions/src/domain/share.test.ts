import { describe, expect, it } from 'vitest';
import { carriesRawFileOrContact, hasDuplicateEmail, shareExpiry, shareState } from './share.ts';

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
