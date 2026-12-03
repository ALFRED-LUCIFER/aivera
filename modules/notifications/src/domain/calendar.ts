// The interviewer's calendar file (AIV-P2-091), RFC 5545, as a pure function: CRLF line endings, lines folded at 75
// octets, text escaped, times in UTC. METHOD:PUBLISH with no ATTENDEE or ORGANIZER, so no address is written into it
// and no RSVP goes back; the UID stays the same across reschedules and SEQUENCE goes up, so calendars update the event.

export type CalendarEvent = {
  uid: string;
  sequence: number;
  /** DTSTAMP: when the time was confirmed. */
  stamp: Date;
  start: Date;
  minutes: number;
  summary: string;
  url: string;
  description: string;
};

const utc = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '');
const escape = (text: string) =>
  text
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
const bytes = new TextEncoder();

/** Folds a content line at 75 octets, never inside a character; continuation lines start with one space. */
export function fold(line: string): string {
  const parts: string[] = [];
  let part = '';
  let size = 0;
  for (const char of line) {
    const n = bytes.encode(char).length;
    // A continuation line's leading space counts towards its 75.
    if (size + n > (parts.length === 0 ? 75 : 74)) {
      parts.push(part);
      part = '';
      size = 0;
    }
    part += char;
    size += n;
  }
  parts.push(part);
  return parts.join('\r\n ');
}

export function buildIcs(event: CalendarEvent): string {
  const end = new Date(event.start.getTime() + event.minutes * 60_000);
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Credalent//Interviews//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${event.uid}`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${utc(event.stamp)}`,
    `DTSTART:${utc(event.start)}`,
    `DTEND:${utc(end)}`,
    `SUMMARY:${escape(event.summary)}`,
    `DESCRIPTION:${escape(event.description)}`,
    `URL:${event.url}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
