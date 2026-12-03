import { describe, expect, it } from 'vitest';
import type { InterviewScheduledData, Sender } from '../../domain/email.ts';
import { renderEmail } from './render.ts';

// AIV-P2-091: the interviewer's email and calendar file. Synthetic cast (personas.md).
const sender: Sender = {
  name: 'Ayesha Perera',
  shortName: 'Ayesha',
  email: 'ayesha.perera@example.com',
  workspace: 'Meridian Talent',
};
const ID = '0190d4a2-0000-7000-9000-000000000060';
const data: InterviewScheduledData = {
  interviewId: ID,
  jobTitle: 'Senior AI Engineer',
  round: 2,
  roundName: 'Round 2, evidence defence',
  scheduledAt: new Date('2026-12-03T07:00:00Z'),
  bookedAt: new Date('2026-11-28T09:15:00Z'),
  link: `https://credalent.example/app/interviews/${ID}`,
  sequence: 0,
};
const ctx = {
  locale: 'en' as const,
  timeZone: 'Asia/Dubai',
  origin: 'https://credalent.example',
  synthetic: false,
  sender,
};

describe('interview-scheduled template', () => {
  it('has the subject with the round, job and time in Gulf time, and no candidate', async () => {
    const { subject } = await renderEmail('interview-scheduled', data, ctx);
    expect(subject).toBe('Round 2 interview: Senior AI Engineer, 3 Dec 2026, 11:00 Gulf time');
  });

  it('renders the plain text and HTML: the facts, "Open the scorecard" to the scorecard page, the member footer', async () => {
    const { text, html } = await renderEmail('interview-scheduled', data, ctx);
    await expect(text).toMatchFileSnapshot('__snapshots__/interview-scheduled.txt');
    expect(html.match(/class="e-button"/g)).toHaveLength(1);
    expect(html).toContain(`href="https://credalent.example/app/interviews/${ID}"`);
    expect(html).toContain('Open the scorecard');
    expect(html).toContain('You are receiving this because you are a member of this workspace.');
    expect(html).not.toContain('Ask us to delete your data');
  });

  it('attaches interview.ics as text/calendar with the slot, the scorecard link and nothing personal', async () => {
    const { attachments } = await renderEmail('interview-scheduled', data, ctx);
    expect(attachments?.map((a) => [a.name, a.contentType])).toEqual([['interview.ics', 'text/calendar']]);
    const ics = (attachments?.[0]?.content ?? '').replaceAll('\r\n ', '');
    for (const line of [
      'METHOD:PUBLISH',
      `UID:${ID}@credalent`,
      'SEQUENCE:0',
      'DTSTART:20261203T070000Z',
      'DTEND:20261203T074500Z',
      'SUMMARY:Round 2 interview · Senior AI Engineer',
      `URL:${data.link}`,
    ])
      expect(ics).toContain(`${line}\r\n`);
    expect(ics).not.toMatch(/ATTENDEE|ORGANIZER|@example\.com/);
  });
});
