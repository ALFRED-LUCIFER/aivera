import { describe, expect, it } from 'vitest';
import { claimsBand, claimsBandWidth } from './claimsBand.ts';

const range = (upTo: number, competencies: number) => {
  const { from, to } = claimsBand(upTo, competencies);
  return `${from}–${to}`;
};

describe('Claims-only bands of the "up to" score (AIV-P1-244)', () => {
  it('is 10 points wide from 6 competencies, 20 below', () => {
    expect(claimsBandWidth(5)).toBe(20);
    expect(claimsBandWidth(6)).toBe(10);
    expect(claimsBand(47, 8).width).toBe(10);
  });

  it('puts the edges of width 10 in the right band', () => {
    expect([0, 9, 10, 47, 99, 100].map((upTo) => range(upTo, 8))).toEqual([
      '0–9',
      '0–9',
      '10–19',
      '40–49',
      '90–100',
      '90–100',
    ]);
  });

  it('puts the edges of width 20 in the right band, the top closing at 100', () => {
    expect([47, 59, 60, 100].map((upTo) => range(upTo, 4))).toEqual(['40–59', '40–59', '60–79', '80–100']);
    expect(range(100, 3)).toBe('80–100');
  });

  it('follows the Gherkin examples', () => {
    expect([range(47, 8), range(47, 6), range(47, 5), range(60, 4), range(100, 3), range(100, 8), range(0, 8)]).toEqual(
      ['40–49', '40–49', '40–59', '60–79', '80–100', '90–100', '0–9'],
    );
  });

  it('states when the width was measured', () => {
    expect(claimsBand(47, 8).measured.toISOString().slice(0, 10)).toBe('2026-12-04');
  });
});
