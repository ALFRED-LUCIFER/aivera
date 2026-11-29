import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { contrast, resolveColour, type Theme } from '../test/theme.ts';
import { BrandTile, type BrandAccent } from './BrandTile.tsx';

const ACCENTS: BrandAccent[] = ['teal', 'ink', 'mulberry', 'amber'];

describe('BrandTile (AIV-P2-077)', () => {
  it('shows the logo as one named image when there is one', () => {
    render(
      <BrandTile label="Gulf Talent Partners logo" initials="GT" logoSrc="/app/branding/logo?v=1" accent="teal" />,
    );
    const logo = screen.getByRole('img', { name: 'Gulf Talent Partners logo' });
    expect(logo.tagName).toBe('IMG');
    expect(logo.getAttribute('src')).toBe('/app/branding/logo?v=1');
  });

  it.each(ACCENTS)('without a logo shows the initials on the %s accent, readable in light and dark', (accent) => {
    render(<BrandTile label="Gulf Talent Partners logo" initials="GT" accent={accent} />);
    const tile = screen.getByRole('img', { name: 'Gulf Talent Partners logo' });
    expect(tile.textContent).toBe('GT');
    expect(tile.className).toContain(`bg-accent-${accent}`);
    for (const theme of ['light', 'dark'] as Theme[])
      expect(
        contrast(resolveColour('text-on-accent', theme) ?? '', resolveColour(`bg-accent-${accent}`, theme) ?? ''),
      ).toBeGreaterThanOrEqual(4.5);
  });
});
