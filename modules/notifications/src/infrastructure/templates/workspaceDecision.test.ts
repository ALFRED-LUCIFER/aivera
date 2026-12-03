import { describe, expect, it } from 'vitest';
import { workspaceRejectedData, type Sender } from '../../domain/email.ts';
import { renderEmail } from './render.ts';

// AIV-P2-039: the creator's approval and rejection emails. Synthetic cast (personas.md): Pia Platform decides on Nadia
// Freelance's workspace.

const pia: Sender = {
  name: 'Pia Platform',
  shortName: 'Pia',
  email: 'pia.platform@example.com',
  workspace: 'Nadia Freelance',
};
const ctx = { locale: 'en' as const, timeZone: 'Asia/Dubai', origin: 'https://credalent.example', synthetic: false };
const footer = [
  '',
  '--',
  'Nadia Freelance',
  'You are receiving this because you created this workspace on Credalent.',
  'Replies go to Pia Platform.',
  'Privacy: https://credalent.example/privacy',
];

describe('workspace-approved template', () => {
  it('Scenario: The operator approves: "Your Credalent workspace is approved", with a link into the app', async () => {
    const { subject, text, html } = await renderEmail(
      'workspace-approved',
      { link: 'https://credalent.example/app' },
      { ...ctx, sender: pia },
    );
    expect(subject).toBe('Your Credalent workspace is approved');
    expect(text).toBe(
      [
        'Sent by Pia Platform, Credalent',
        '',
        'Approved · Nadia Freelance',
        '',
        'NADIA FREELANCE IS APPROVED',
        '',
        'Pia Platform at Credalent approved your workspace. Sign in to add your first job.',
        '',
        'Open Credalent:',
        'https://credalent.example/app',
        ...footer,
      ].join('\n'),
    );
    expect(html).toContain('href="https://credalent.example/app"');
  });
});

describe('workspace-rejected template', () => {
  it('Scenario: The operator rejects with a reason: "Your Credalent workspace was not approved", with the reason', async () => {
    const { subject, text, html } = await renderEmail(
      'workspace-rejected',
      { reason: "Outside the pilot's agreed teams" },
      { ...ctx, sender: pia },
    );
    expect(subject).toBe('Your Credalent workspace was not approved');
    expect(text).toBe(
      [
        'Sent by Pia Platform, Credalent',
        '',
        'NADIA FREELANCE WAS NOT APPROVED',
        '',
        'Pia Platform at Credalent reviewed your workspace and did not approve it. It stays closed to new work.',
        '',
        'Reason',
        "“Outside the pilot's agreed teams”",
        '',
        'Questions? Reply to this email and it goes to Pia.',
        ...footer,
      ].join('\n'),
    );
    expect(html).toContain('Outside the pilot&#x27;s agreed teams');
  });

  it('refuses a reason under 10 characters, as the console does', () => {
    expect(workspaceRejectedData.safeParse({ reason: 'Too short' }).success).toBe(false);
  });
});

// SAFETY: mutation check: appended sender.workspace to the subject in WorkspaceDecision.tsx -> this test failed
describe('Scenario: No personal data in email subjects', () => {
  it('neither subject names the operator, the creator or the workspace', async () => {
    for (const [template, data] of [
      ['workspace-approved', { link: 'https://credalent.example/app' }],
      ['workspace-rejected', { reason: "Outside the pilot's agreed teams" }],
    ] as const) {
      const { subject } = await renderEmail(template, data, { ...ctx, sender: pia });
      expect(subject).not.toMatch(/Nadia|Freelance|Pia|Platform|example\.com/);
    }
  });
});
