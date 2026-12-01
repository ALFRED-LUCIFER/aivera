import { describe, expect, it } from 'vitest';
import { CandidateError } from './person.ts';
import { NOTE_MAX, noteBody } from './note.ts';

describe('noteBody (AIV-P1-208)', () => {
  it('trims and keeps a note of up to 2,000 characters', () => {
    expect(noteBody('  Phone screen: available from January.\n')).toBe('Phone screen: available from January.');
    expect(noteBody('a'.repeat(NOTE_MAX))).toHaveLength(2000);
    // An emoji is one character, as PostgreSQL counts it.
    expect(noteBody('🙂'.repeat(NOTE_MAX))).toHaveLength(4000);
  });

  it.each(['', '   \n\t', 'a'.repeat(NOTE_MAX + 1)])('refuses an empty, blank or 2,001-character note (%#)', (raw) => {
    expect(() => noteBody(raw)).toThrow(CandidateError);
  });

  it('the refusal names the limit, never the text', () => {
    const raw = `Secret ${'a'.repeat(NOTE_MAX)}`;
    expect(() => noteBody(raw)).toThrow('A note can be up to 2,000 characters');
    try {
      noteBody(raw);
    } catch (error) {
      expect(String(error)).not.toContain('Secret');
    }
  });
});
