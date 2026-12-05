import { describe, expect, it } from 'vitest';
import { packSharedData, type PackSharedData, type Sender } from '../../domain/email.ts';
import { renderEmail } from './render.ts';

// AIV-P2-013: the email to a client a recruiter shared a decision pack with, against the EPack artboard
// (docs/01-design/artboards/EPack.dc.html). Synthetic cast only.

const sender: Sender = {
  name: 'Layla Haddad',
  shortName: 'Layla',
  email: 'layla.haddad@example.com',
  workspace: 'Gulf Talent Partners',
};
const data: PackSharedData = {
  jobTitle: 'Senior AI Engineer',
  count: 3,
  competencies: 6,
  expiresAt: new Date('2026-12-01T08:00:00Z'),
  link: 'https://credalent.example/share/9fK2xQ7mT4vB9fK2xQ7mT4vB9fK2xQ7mT4vB9fK2xQ7',
};
const ctx = {
  locale: 'en' as const,
  timeZone: 'Asia/Dubai',
  origin: 'https://credalent.example',
  synthetic: false,
  sender,
};

describe('pack-shared template', () => {
  it('renders the EPack plain-text version: counts and the job only, no candidate evidence', async () => {
    const { subject, text } = await renderEmail('pack-shared', data, ctx);
    expect(subject).toBe('Shortlist ready for your decision: Senior AI Engineer');
    expect(text).toBe(
      [
        'Sent by Layla Haddad at Gulf Talent Partners through Credalent',
        '',
        'Decision needed · Shortlist',
        '',
        'THE SHORTLIST IS READY FOR YOUR DECISION',
        '',
        'Layla Haddad at Gulf Talent Partners prepared a shortlist of 3 for Senior AI Engineer. Open it to choose who to interview.',
        '',
        'For each candidate you will see what their work proves against the 6 competencies, and what still rests on their word.',
        '',
        '*The link works until 1 Dec 2026.* Ask the recruiter for a new one after that.',
        '',
        'Note: Credalent recommends. You decide. No candidate is contacted from the shortlist page.',
        '',
        'Open the shortlist:',
        data.link,
        '',
        '--',
        'Gulf Talent Partners',
        'You are receiving this because a recruiter shared a shortlist with you.',
        'Replies go to Layla Haddad.',
        'Privacy: https://credalent.example/privacy',
      ].join('\n'),
    );
  });

  it('renders the HTML with the preheader and one button to the link', async () => {
    const { html } = await renderEmail('pack-shared', data, ctx);
    expect(html).toContain('3 candidates, with what is proven and what still needs testing.');
    expect(html.split(`href="${data.link}"`).length - 1).toBeGreaterThanOrEqual(1);
  });

  it('refuses a link that is not http(s) and a pack with no candidate', () => {
    expect(packSharedData.safeParse({ ...data, link: 'javascript:alert(1)' }).success).toBe(false);
    expect(packSharedData.safeParse({ ...data, count: 0 }).success).toBe(false);
  });
});

// AIV-P1-268: the one automatic reminder. No artboard: it follows ELayout and EPack, the highlighter on the date.
describe('pack-reminder template', () => {
  it('names the job and the workspace, never a candidate, and marks the answer-by day as what to do', async () => {
    const { subject, text, html } = await renderEmail('pack-reminder', { ...data, answerBy: '2026-12-08' }, ctx);
    expect(subject).toBe('A reminder: your answer on the shortlist for Senior AI Engineer');
    expect(text).toContain('*Answer by Tue 8 Dec.* The recruiter books the interviews you choose.');
    expect(text).toContain('Layla Haddad at Gulf Talent Partners asked for your answer on the shortlist for Senior AI');
    expect(html).toContain('Answer by Tue 8 Dec.');
  });
});
