import { describe, expect, it } from 'vitest';
import { MEETING_URL_MAX, meetingToolOf, meetingUrlSchema } from './meetingLink.ts';

// AIV-P1-197: synthetic links only; meeting ids are made up.
describe('meetingUrlSchema', () => {
  it.each([
    ['https://teams.microsoft.com/l/meetup-join/19%3ameeting_synthetic%40thread.v2/0', 'teams'],
    ['https://teams.live.com/meet/9300000000000', 'teams'],
    ['https://meet.google.com/abc-defg-hij', 'meet'],
    ['https://us02web.zoom.us/j/81000000000', 'zoom'],
    ['https://zoom.us/j/81000000000', 'zoom'],
  ])('accepts %s as %s', (link, tool) => {
    expect(meetingUrlSchema.safeParse(link).success).toBe(true);
    expect(meetingToolOf(link)).toBe(tool);
  });

  // SAFETY: mutation check: replaced the exact host match with host.endsWith('zoom.us') -> the evilzoom.us case failed
  it.each([
    'http://teams.microsoft.com/l/meetup-join/19%3a0/0',
    'https://teams.microsoft.com.credalent.example/l/meetup-join/0',
    'https://evilzoom.us/j/1',
    'https://meet.credalent.example/abc',
    'javascript:alert(1)',
    'https://user:secret@teams.microsoft.com/l/meetup-join/0',
    'https://teams.microsoft.com:8443/l/meetup-join/0',
    'not a link',
  ])('refuses %s', (link) => {
    expect(meetingUrlSchema.safeParse(link).success).toBe(false);
    expect(meetingToolOf(link)).toBeNull();
  });

  it('takes 2,000 characters and refuses 2,001, never repeating the link in its message', () => {
    const base = 'https://teams.microsoft.com/l/meetup-join/';
    expect(meetingUrlSchema.safeParse(base + 'a'.repeat(MEETING_URL_MAX - base.length)).success).toBe(true);
    const long = base + 'a'.repeat(MEETING_URL_MAX - base.length + 1);
    const result = meetingUrlSchema.safeParse(long);
    expect(result.success).toBe(false);
    expect(JSON.stringify(result.error?.issues)).not.toContain('meetup-join');
  });
});
