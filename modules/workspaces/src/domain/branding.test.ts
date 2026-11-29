import { describe, expect, it } from 'vitest';
import { ACCENTS, DEFAULT_ACCENT, parseBranding } from './branding.ts';
import { SettingsError } from './settings.ts';

const logo = '0190d4a2-0000-7000-8000-000000000001';

describe('Workspace branding (AIV-P2-077)', () => {
  it('the accents are the four ADR-016 token names, ink by default', () => {
    expect(ACCENTS).toEqual(['teal', 'ink', 'mulberry', 'amber']);
    expect(DEFAULT_ACCENT).toBe('ink');
  });

  it('keeps a valid branding and trims the name', () => {
    expect(parseBranding({ name: '  Gulf Talent Partners ', accent: 'teal', logoFileId: logo })).toEqual({
      name: 'Gulf Talent Partners',
      accent: 'teal',
      logoFileId: logo,
    });
  });

  it.each([
    [{ name: 'Gulf Talent Partners', accent: '#0B3D5C', logoFileId: null }, 'Choose one of the four accents.'],
    [{ name: '   ', accent: 'teal', logoFileId: null }, 'Enter the workspace name.'],
    [{ name: 'x'.repeat(101), accent: 'teal', logoFileId: null }, 'Use at most 100 characters.'],
    [{ name: 'Gulf Talent Partners', accent: 'teal', logoFileId: 'logo.png' }, undefined],
    [{ name: 'Gulf Talent Partners', accent: 'teal', logoFileId: null, colour: 'red' }, undefined],
  ])('refuses %j', (input, message) => {
    expect(() => parseBranding(input)).toThrow(SettingsError);
    if (message) expect(() => parseBranding(input)).toThrow(message);
  });
});
