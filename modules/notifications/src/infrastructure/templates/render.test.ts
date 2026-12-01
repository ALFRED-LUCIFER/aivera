import { describe, expect, it } from 'vitest';
import { evidenceRequestData, type EvidenceRequestData, type Sender } from '../../domain/email.ts';
import { color } from './components.tsx';
import { renderEmail } from './render.ts';

// AIV-P0-017: the evidence-request template against the EEvidence artboard (docs/01-design/artboards). Synthetic cast.

const sender: Sender = {
  name: 'Layla Haddad',
  shortName: 'Layla',
  email: 'layla.haddad@example.com',
  workspace: 'Gulf Talent Partners',
};
const data: EvidenceRequestData = {
  jobTitle: 'Senior AI Engineer',
  message:
    'Hi Sara,\n\nCould you share anything that shows (1) the Gulf Arabic evaluation set you described and (2) the cost cut?\nA link or file is fine.',
  link: 'https://credalent.example/l/9fK2xQ7mT4vB',
  deleteUrl: 'https://credalent.example/l/delete-9fK2xQ',
};
const ctx = (synthetic: boolean) => ({
  locale: 'en' as const,
  timeZone: 'Asia/Dubai',
  origin: 'https://credalent.example',
  synthetic,
  sender,
});

describe('evidence-request template', () => {
  it('has the artboard subject, with the job and no personal data', async () => {
    const { subject } = await renderEmail('evidence-request', data, ctx(false));
    expect(subject).toBe('A request about your application: Senior AI Engineer');
  });

  it('renders the artboard plain-text version', async () => {
    const { text } = await renderEmail('evidence-request', data, ctx(false));
    await expect(text).toMatchFileSnapshot('__snapshots__/evidence-request.txt');
  });

  it('renders the HTML: preheader, heading, the confirmed message, one button with its copy link, footer', async () => {
    const { html } = await renderEmail('evidence-request', data, ctx(false));
    expect(html).toMatch(/^<!DOCTYPE html/);
    expect(html).toContain('<html lang="en" dir="ltr">');
    expect(html).toContain('The recruiter would like to see more of your work.');
    expect(html).toContain('More evidence would help your application');
    expect(html).toContain('Sent by Layla Haddad at Gulf Talent Partners through Credalent');
    // The message as confirmed, a paragraph per block and a line break per line; nothing in it highlighted.
    expect(html).toContain('Hi Sara,');
    expect(html).toContain('the cost cut?<br/>A link or file is fine.');
    expect(html).not.toMatch(/<span class="e-hl"/);
    expect(html.match(/class="e-button"/g)).toHaveLength(1);
    expect(html.match(/href="https:\/\/credalent.example\/l\/9fK2xQ7mT4vB"/g)).toHaveLength(1);
    expect(html).toContain('Button not working? Copy this link:');
    expect(html).toContain('Questions? Reply to this email and it goes to Layla.');
    expect(html).toContain('href="https://credalent.example/l/delete-9fK2xQ"');
    expect(html).toContain('src="https://credalent.example/brand/credalent-mark.png"');
    expect(html).not.toContain('Synthetic data');
    // SAFETY: mutation check: logo path back to /brand/aivera-mark.png -> this assertion failed
    expect(html).not.toMatch(/aivera/i);
  });

  it('ships the dark colours in a prefers-color-scheme block', async () => {
    const { html } = await renderEmail('evidence-request', data, ctx(false));
    expect(html).toContain('@media (prefers-color-scheme:dark)');
    expect(html).toContain(`.e-card{background-color:${color.dark.card}!important`);
    expect(html).toContain(`.e-hl{background-color:${color.dark.highlight}!important;color:${color.dark.onHighlight}`);
  });

  it('adds the synthetic-data band in development, in HTML and plain text', async () => {
    const { html, text } = await renderEmail('evidence-request', data, ctx(true));
    expect(html).toContain('Practice data: nothing here is a real person');
    expect(text.split('\n')[0]).toBe('Practice data: nothing here is a real person');
  });

  it('leaves out the delete-data link until it exists (AIV-P2-090)', async () => {
    const { deleteUrl: _none, ...withoutDelete } = data;
    const { html, text } = await renderEmail('evidence-request', withoutDelete, ctx(false));
    expect(html).not.toContain('Ask us to delete your data');
    expect(text).not.toContain('Ask us to delete your data');
  });
});

// AIV-P1-040: the reminder against the EEvRemind artboard.
describe('evidence-request-reminder template', () => {
  const reminder = { ...data, sentAt: new Date('2026-11-18T09:00:00.000Z'), last: false };

  it('has the artboard subject and plain text: the original request, the same link, one more reminder at most', async () => {
    const { subject, text } = await renderEmail('evidence-request-reminder', reminder, ctx(false));
    expect(subject).toBe('A reminder about your application: Senior AI Engineer');
    await expect(text).toMatchFileSnapshot('__snapshots__/evidence-request-reminder.txt');
  });

  it('renders the HTML with the confirmed message quoted, one button to the original link, nothing highlighted', async () => {
    const { html } = await renderEmail('evidence-request-reminder', reminder, ctx(false));
    expect(html).toContain('Your evidence request is still open.');
    expect(html).toContain('A reminder: your evidence request is still open');
    expect(html).toContain('Layla Haddad at Gulf Talent Partners asked for more evidence on 18 Nov.');
    expect(html).toContain('The original request');
    expect(html).toContain('the cost cut?<br/>A link or file is fine.');
    expect(html).not.toMatch(/<span class="e-hl"/);
    expect(html.match(/class="e-button"/g)).toHaveLength(1);
    expect(html.match(/href="https:\/\/credalent.example\/l\/9fK2xQ7mT4vB"/g)).toHaveLength(1);
    expect(html).toContain('You will get one more reminder at most. Replies go to Layla.');
  });

  it('says the last reminder is the last', async () => {
    const { text } = await renderEmail('evidence-request-reminder', { ...reminder, last: true }, ctx(false));
    expect(text).toContain('This is the last reminder. Replies go to Layla.');
    expect(text).not.toContain('one more reminder');
  });
});

describe('evidence-request data schema', () => {
  it('names a missing job title', () => {
    const { jobTitle: _missing, ...withoutTitle } = data;
    const result = evidenceRequestData.safeParse(withoutTitle);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['jobTitle']);
  });

  it('refuses a link that is not http(s) and an empty message', () => {
    expect(evidenceRequestData.safeParse({ ...data, link: 'ftp://credalent.example/l/x' }).success).toBe(false);
    expect(evidenceRequestData.safeParse({ ...data, message: '  ' }).success).toBe(false);
  });
});
