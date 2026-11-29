import { describe, expect, it } from 'vitest';
import tokens from './tokens.json' with { type: 'json' };

// ADR-016 point 1: a workspace accent is one of these four tokens, so "Checked for contrast before saving" is this test.
const ACCENTS = ['accent-teal', 'accent-ink', 'accent-mulberry', 'accent-amber'] as const;
const GROUNDS = ['surface', 'surface-raised', 'surface-subtle', 'bg'] as const;

const luminance = (hex: string) => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** WCAG 2.2 contrast ratio. */
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].toSorted((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe('Workspace accents (ADR-016)', () => {
  it('ink on white is 17.6:1 and white on white 1:1 (the formula)', () => {
    expect(contrast('#1B1720', '#FFFFFF')).toBeCloseTo(17.65, 1);
    expect(contrast('#FFFFFF', '#FFFFFF')).toBe(1);
  });

  for (const theme of ['light', 'dark'] as const) {
    const c: Record<string, string> = tokens.color[theme];
    it.each(ACCENTS)(`${theme}: --on-accent on --%s, and --%s as text on every surface, reach 4.5:1`, (accent) => {
      const value = c[accent] ?? '';
      expect(contrast(c['on-accent'] ?? '', value)).toBeGreaterThanOrEqual(4.5);
      for (const ground of GROUNDS) expect(contrast(value, c[ground] ?? '')).toBeGreaterThanOrEqual(4.5);
    });
  }
});
