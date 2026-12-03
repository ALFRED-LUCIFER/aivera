import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSealer } from './seal.ts';

const key = randomBytes(32).toString('base64');

describe('createSealer', () => {
  it('round-trips a value and never stores it in the clear', () => {
    const sealer = createSealer(key);
    const sealed = sealer.seal({ to: 'sara.alqahtani@example.com' });
    expect(sealed).not.toContain('example.com');
    expect(sealer.open(sealed)).toEqual({ to: 'sara.alqahtani@example.com' });
  });

  it('refuses a tampered value and a value sealed with another key', () => {
    const sealed = createSealer(key).seal({ to: 'sara.alqahtani@example.com' });
    const [v, iv, tag, body] = sealed.split('.');
    const flipped = Buffer.from(body ?? '', 'base64');
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(() => createSealer(key).open([v, iv, tag, flipped.toString('base64')].join('.'))).toThrow();
    expect(() => createSealer(randomBytes(32).toString('base64')).open(sealed)).toThrow();
  });

  it('hashes an address the same way whatever its case, without containing it', () => {
    const sealer = createSealer(key);
    const hash = sealer.hash('Sara.AlQahtani@example.com');
    expect(hash).toBe(sealer.hash(' sara.alqahtani@example.com '));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses a key that is not 32 bytes', () => {
    expect(() => createSealer(randomBytes(16).toString('base64'))).toThrow('32 bytes');
  });
});

// AIV-P2-091: an email with its calendar file round-trips sealed, and the sealed text holds no readable calendar.
describe('sealing an attachment', () => {
  it('opens to the same attachment, and the sealed value is not the calendar text', () => {
    const sealer = createSealer(Buffer.from('test-only-not-a-secret-32-bytes!').toString('base64'));
    const ics = 'BEGIN:VCALENDAR\r\nSUMMARY:Round 2 interview\r\nEND:VCALENDAR\r\n';
    const value = {
      subject: 's',
      attachments: [{ name: 'interview.ics', contentType: 'text/calendar', content: ics }],
    };
    const sealed = sealer.seal(value);
    expect(sealed).not.toContain('VCALENDAR');
    expect(Buffer.from(sealed.split('.')[3] ?? '', 'base64').toString('utf8')).not.toContain('VCALENDAR');
    expect(sealer.open(sealed)).toEqual(value);
  });
});
