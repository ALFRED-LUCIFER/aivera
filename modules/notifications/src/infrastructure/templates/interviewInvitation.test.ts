import { describe, expect, it } from 'vitest';
import { interviewInvitationData, type InterviewInvitationData, type Sender } from '../../domain/email.ts';
import { renderEmail } from './render.ts';

// AIV-P2-090: the interview invitation against the Message artboard's Round 2 draft. Synthetic cast (personas.md).

const sender: Sender = {
  name: 'Ayesha Perera',
  shortName: 'Ayesha',
  email: 'ayesha.perera@example.com',
  workspace: 'Meridian Talent',
};
const data: InterviewInvitationData = {
  jobTitle: 'Senior AI Engineer',
  firstName: 'Sara',
  round: 2,
  roundName: 'Round 2, evidence defence',
  interviewer: 'Hassan Barakat',
  scheduledAt: new Date('2026-12-03T07:00:00Z'),
  competencies: ['Retrieval and evaluation', 'Cost and reliability'],
  deleteUrl: 'https://credalent.example/l/delete/c2lnbmVkLXRva2Vu',
};
const ctx = {
  locale: 'en' as const,
  timeZone: 'Asia/Dubai',
  origin: 'https://credalent.example',
  synthetic: false,
  sender,
};

describe('interview-invitation template', () => {
  it('has the subject with the job only, and no name in it', async () => {
    const { subject } = await renderEmail('interview-invitation', data, ctx);
    expect(subject).toBe('An update on your application: Senior AI Engineer');
  });

  it('renders the plain text: round, with, when in Gulf time from the stored UTC time, length, reply line', async () => {
    const { text } = await renderEmail('interview-invitation', data, ctx);
    await expect(text).toMatchFileSnapshot('__snapshots__/interview-invitation.txt');
    expect(text).toContain('When: Thursday 3 December 2026, 11:00 Gulf time');
    expect(text).toContain('Length: About 45 minutes');
    expect(text).toContain('*Reply to this email* if this time does not suit you.');
    expect(text).toContain('Ask us to delete your data: https://credalent.example/l/delete/c2lnbmVkLXRva2Vu');
    expect(text).not.toMatch(/choose a time/i);
  });

  it('renders the HTML with the delete-data link, the reply highlighted and no button', async () => {
    const { html } = await renderEmail('interview-invitation', data, ctx);
    expect(html).toContain('Through to Round 2');
    expect(html).toContain('Dear Sara,');
    expect(html).toContain('Hassan Barakat');
    expect(html).toContain('Expect questions on Retrieval and evaluation, Cost and reliability.');
    expect(html).toMatch(/<span class="e-hl"[^>]*>Reply to this email<\/span>/);
    expect(html).not.toContain('class="e-button"');
    expect(html).toContain('href="https://credalent.example/l/delete/c2lnbmVkLXRva2Vu"');
  });

  it('greets a person with no name yet without one, and requires the delete link', async () => {
    const { text } = await renderEmail('interview-invitation', { ...data, firstName: null }, ctx);
    expect(text).toContain('Hello,');
    const { deleteUrl: _, ...withoutLink } = data;
    expect(interviewInvitationData.safeParse(withoutLink).success).toBe(false);
  });
});
