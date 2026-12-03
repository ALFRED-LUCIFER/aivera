import { describe, expect, it } from 'vitest';
import type { ClientRespondedData, Sender } from '../../domain/email.ts';
import { renderEmail } from './render.ts';

// AIV-P2-015: the email to the recruiter when the client sent their choices. Synthetic cast only.

const client: Sender = {
  name: 'CPO, Payments',
  shortName: 'CPO, Payments',
  email: 'cpo.payments@example.com',
  workspace: 'Gulf Talent Partners',
};
const data: ClientRespondedData = {
  jobTitle: 'Senior AI Engineer',
  client: 'CPO, Payments',
  link: 'https://credalent.example/app/jobs/0190d4a2-0000-7000-8000-000000000001/packs/0190d4a2-0000-7000-8000-000000000002',
};
const ctx = {
  locale: 'en' as const,
  timeZone: 'Asia/Dubai',
  origin: 'https://credalent.example',
  synthetic: false,
  sender: client,
};

describe('client-responded template', () => {
  it('links to the pack and carries the job and the client only, with no choice or candidate evidence', async () => {
    const { subject, text } = await renderEmail('client-responded', data, ctx);
    expect(subject).toBe('Client decisions received: Senior AI Engineer');
    expect(text).toBe(
      [
        'Sent by CPO, Payments at Gulf Talent Partners through Credalent',
        '',
        'Client decisions received · Senior AI Engineer',
        '',
        'THE CLIENT SENT THEIR DECISIONS ON THE SENIOR AI ENGINEER SHORTLIST',
        '',
        'CPO, Payments chose who to interview, hold or pass on the Senior AI Engineer shortlist, with any feedback for you. Open the pack to see them next to each candidate and arrange the next round.',
        '',
        "Note: The client's choice informs. No candidate's stage changes until a decision is recorded in the pack.",
        '',
        'Open the pack:',
        data.link,
        '',
        '--',
        'Gulf Talent Partners',
        'You are receiving this because you are a member of this workspace.',
        'Replies go to CPO, Payments.',
        'Privacy: https://credalent.example/privacy',
      ].join('\n'),
    );
  });
});
