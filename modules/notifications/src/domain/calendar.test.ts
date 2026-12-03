import { describe, expect, it } from 'vitest';
import { buildIcs, fold, type CalendarEvent } from './calendar.ts';

// AIV-P2-091: the interviewer's calendar file against RFC 5545. Synthetic data.
const event: CalendarEvent = {
  uid: '0190d4a2-0000-7000-9000-000000000060@credalent',
  sequence: 0,
  stamp: new Date('2026-11-28T09:15:00.000Z'),
  start: new Date('2026-12-03T07:00:00.000Z'),
  minutes: 45,
  summary: 'Round 2 interview · Senior AI Engineer',
  url: 'https://credalent.example/app/interviews/0190d4a2-0000-7000-9000-000000000060',
  description: 'Open the scorecard: https://credalent.example/app/interviews/0190d4a2-0000-7000-9000-000000000060',
};
const octets = (line: string) => new TextEncoder().encode(line).length;

describe('buildIcs', () => {
  it('writes the slot in UTC, METHOD:PUBLISH, the stable UID and SEQUENCE, with CRLF line endings', () => {
    const ics = buildIcs(event);
    expect(ics.endsWith('\r\n')).toBe(true);
    expect(ics.replaceAll('\r\n', '')).not.toContain('\n');
    const unfolded = ics.replaceAll('\r\n ', '').split('\r\n');
    for (const line of [
      'METHOD:PUBLISH',
      'UID:0190d4a2-0000-7000-9000-000000000060@credalent',
      'SEQUENCE:0',
      'DTSTAMP:20261128T091500Z',
      'DTSTART:20261203T070000Z',
      'DTEND:20261203T074500Z',
      'SUMMARY:Round 2 interview · Senior AI Engineer',
      `URL:${event.url}`,
    ])
      expect(unfolded).toContain(line);
    expect(ics).not.toMatch(/ATTENDEE|ORGANIZER/);
  });

  it('goes up in SEQUENCE for a reschedule, keeping the UID', () => {
    const moved = buildIcs({ ...event, sequence: 1, start: new Date('2026-12-04T10:00:00.000Z') });
    expect(moved).toContain('SEQUENCE:1\r\n');
    expect(moved).toContain('DTSTART:20261204T100000Z\r\n');
    expect(moved).toContain(`UID:${event.uid}\r\n`);
  });

  it('escapes commas, semicolons, backslashes and newlines in text', () => {
    const ics = buildIcs({ ...event, summary: 'Round 1; a, b\\c\nd' });
    expect(ics.replaceAll('\r\n ', '')).toContain('SUMMARY:Round 1\\; a\\, b\\\\c\\nd\r\n');
    // A bare carriage return would end the content line early.
    expect(buildIcs({ ...event, summary: 'a\rb' })).toContain('SUMMARY:a\\nb\r\n');
  });

  it('folds lines at 75 octets without splitting a character, and unfolds to the same line', () => {
    const line = `DESCRIPTION:${'·'.repeat(60)}${'x'.repeat(40)}`;
    const folded = fold(line);
    for (const part of folded.split('\r\n')) expect(octets(part)).toBeLessThanOrEqual(75);
    expect(
      folded
        .split('\r\n')
        .slice(1)
        .every((part) => part.startsWith(' ')),
    ).toBe(true);
    expect(folded.replaceAll('\r\n ', '')).toBe(line);
    expect(fold('SHORT:line')).toBe('SHORT:line');
  });
});
