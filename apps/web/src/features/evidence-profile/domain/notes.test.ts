import { describe, expect, it } from 'vitest';
import { addNoteSchema, NOTE_MAX, noteBodySchema, tooLong } from './notes.ts';

// AIV-P1-208: the note body as the field and the server action check it.
describe('noteBodySchema', () => {
  it('keeps a trimmed note of up to 2,000 characters', () => {
    expect(noteBodySchema.parse('  Phone screen: available from January. ')).toBe(
      'Phone screen: available from January.',
    );
    expect(noteBodySchema.safeParse('a'.repeat(NOTE_MAX)).success).toBe(true);
  });

  it.each(['', '   \n ', 'a'.repeat(NOTE_MAX + 1)])('refuses an empty, blank or 2,001-character note (%#)', (body) => {
    expect(noteBodySchema.safeParse(body).success).toBe(false);
  });

  it('tooLong is true from 2,001 characters, so the field names the limit', () => {
    expect(tooLong('a'.repeat(NOTE_MAX))).toBe(false);
    expect(tooLong('a'.repeat(NOTE_MAX + 1))).toBe(true);
  });

  it('the action input takes opaque ids and the body only', () => {
    const ids = { candidateId: '0190d4a2-0000-7000-8000-0000000000a1', jobId: '0190d4a2-0000-7000-8000-0000000000b1' };
    expect(addNoteSchema.safeParse({ ...ids, body: 'ok' }).success).toBe(true);
    expect(addNoteSchema.safeParse({ ...ids, body: 'ok', authorUserId: ids.jobId }).success).toBe(false);
  });
});
