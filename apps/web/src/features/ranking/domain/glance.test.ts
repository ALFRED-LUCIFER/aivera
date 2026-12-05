import { intlConfig } from '@credalent/i18n';
import { describe, expect, it } from 'vitest';
import { glanceStatus, saysNothingInspected, type GlanceRow } from './glance.ts';

// AIV-P1-256. The ticket's table, on an 8-competency guide whose claims-only bands are 10 wide.
const measured = new Date('2026-12-04T08:00:00.000Z');
const band = (from: number) => ({ from, to: from + 9, width: 10, measured });
const claims = (upTo: number, meetsNeed = 0): GlanceRow => ({
  backedScore: 0,
  meetsNeed,
  competencyCount: 8,
  band: band(Math.floor(upTo / 10) * 10),
});
const backed = (backedScore: number, meetsNeed: number, competencyCount = 8): GlanceRow => ({
  backedScore,
  meetsNeed,
  competencyCount,
  band: null,
});

describe('glanceStatus', () => {
  it('Scenario Outline: alone in the highest claims-only band reads "Strongest on paper"', () => {
    const row = claims(49);
    expect(glanceStatus(row, [row, claims(12)])).toEqual({
      key: 'strongestOnPaper',
      meets: 0,
      count: 8,
      status: 'informational',
    });
  });

  it('Scenario Outline: a shared top band names no one strongest', () => {
    const rows = [claims(47), claims(41), claims(49)];
    expect(rows.map((row) => glanceStatus(row, rows).key)).toEqual(['onPaper', 'onPaper', 'onPaper']);
  });

  it('Scenario Outline: a band below another reads "On paper only"', () => {
    const row = claims(12);
    expect(glanceStatus(row, [claims(49), row])).toMatchObject({ key: 'onPaper', status: 'informational' });
  });

  it('a lone top band below a backed candidate is still the strongest on paper', () => {
    const row = claims(49);
    expect(glanceStatus(row, [backed(35, 1), row, claims(12)]).key).toBe('strongestOnPaper');
  });

  it.each([
    [35, 1, 'meetsSome', 'informational'],
    [10, 0, 'meetsSome', 'informational'],
    [72, 8, 'meetsAll', 'supported'],
  ] as const)(
    'Scenario Outline: %i backed, at the needed level on %i of 8 reads %s (%s)',
    (score, meets, key, status) => {
      const row = backed(score, meets);
      expect(glanceStatus(row, [row, claims(49)])).toEqual({ key, meets, count: 8, status });
    },
  );

  it('a guide with no competency never reads "meets all"', () => {
    const row = backed(10, 0, 0);
    expect(glanceStatus(row, [row]).key).toBe('meetsSome');
  });

  // SAFETY: mutation check: the `row.backedScore === 0` branch removed -> this test failed (a claims-only candidate
  // whose stored count met the need on all 8 read "Inspected work meets the need on all 8")
  it('a claims-only candidate is never "meets", whatever the stored count says (AGENTS.md 1.6)', () => {
    const row = claims(49, 8);
    for (const rows of [[row], [row, claims(47)], [backed(72, 8), row]])
      expect(['onPaper', 'strongestOnPaper']).toContain(glanceStatus(row, rows).key);
  });

  it('never uses the error or the amber status', () => {
    const rows = [claims(49), claims(47), claims(12), backed(35, 1), backed(72, 8)];
    for (const row of rows) expect(['supported', 'informational']).toContain(glanceStatus(row, rows).status);
  });

  it('saysNothingInspected is true for the two "on paper" lines only', () => {
    const lone = claims(49);
    expect(saysNothingInspected(glanceStatus(lone, [lone]))).toBe(true);
    expect(saysNothingInspected(glanceStatus(lone, [lone, claims(48)]))).toBe(true);
    expect(saysNothingInspected(glanceStatus(backed(35, 1), [lone]))).toBe(false);
    expect(saysNothingInspected(undefined)).toBe(false);
  });
});

describe('the status copy (ranking.glance)', () => {
  // SAFETY: mutation check: `onPaper` reworded to "On paper only · does not pass yet" in en.json -> this test failed
  it('no status word is a verdict (AGENTS.md 1.5)', async () => {
    const copy: Record<string, string> = (await intlConfig('en', 'UTC')).messages.ranking.glance;
    expect(Object.keys(copy).toSorted()).toEqual(['meetsAll', 'meetsSome', 'onPaper', 'strongestOnPaper']);
    for (const message of Object.values(copy))
      expect(message).not.toMatch(/\b(select|reject|hir|pass|fail|advanc|shortlist|weak|poor|unqualified)/i);
  });
});
