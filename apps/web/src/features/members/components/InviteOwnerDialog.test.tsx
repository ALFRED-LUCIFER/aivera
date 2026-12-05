// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { inviteOwnerSchema, type InviteOwnerView } from '../domain/members.ts';
import { InviteOwnerDialog } from './InviteOwnerDialog.tsx';

// AIV-P1-280: "Invite a hiring owner" for one job. The server action and its refusals are memberActions.test.ts and
// tests/integration/src/workspaces.test.ts. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const JOB = '0190d4a2-0000-7000-9000-000000001281';
const INVITATION = '0190d4a2-0000-7000-9000-000000002281';
const view = (changes: Partial<InviteOwnerView> = {}): InviteOwnerView => ({
  open: true,
  onOpenChange: vi.fn(),
  name: 'Huda Client',
  onNameChange: vi.fn(),
  email: 'huda@example.com',
  onEmailChange: vi.fn(),
  reason: 'Signs off the hire for this job',
  onReasonChange: vi.fn(),
  canConfirm: true,
  link: null,
  emailed: null,
  copyFailed: false,
  onConfirm: vi.fn(async () => {}),
  onCopyAgain: vi.fn(async () => {}),
  ...changes,
});
const show = (v: InviteOwnerView, outbound = false, copyAgainId: string | null = null) =>
  render(
    <IntlProvider {...intl}>
      <InviteOwnerDialog
        view={v}
        jobTitle="Senior QA Automation Engineer (E2E run 6 Dec)"
        outbound={outbound}
        copyAgainId={copyAgainId}
        trigger={<button type="button">Invite a hiring owner</button>}
      />
    </IntlProvider>,
  );

describe('the invite form schema', () => {
  it.each([
    ['a name, an email and a reason', {}, true],
    ['no name', { name: ' ' }, false],
    ['a bad email', { email: 'huda' }, false],
    ['no reason', { reason: '' }, false],
    ['a job that is not an id', { jobId: 'job-1' }, false],
  ])('%s', (_, changes, ok) => {
    const input = {
      jobId: JOB,
      role: 'hiring_owner',
      name: 'Huda Client',
      email: 'huda@example.com',
      reason: 'Signs off the hire',
      ...changes,
    };
    expect(inviteOwnerSchema.safeParse(input).success).toBe(ok);
  });
});

describe('Scenario: Invite from Add a job or the job header', () => {
  it('shows the name, email and pre-filled reason, and what Huda gets: this job only', () => {
    show(view());
    expect(screen.getByRole('dialog', { name: 'Invite a hiring owner' })).toBeTruthy();
    expect((screen.getByLabelText('Name') as HTMLInputElement).value).toBe('Huda Client');
    expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('huda@example.com');
    expect((screen.getByLabelText('Reason, recorded in the audit log') as HTMLTextAreaElement).value).toBe(
      'Signs off the hire for this job',
    );
    expect(
      screen.getByText(
        'Huda Client gets access to Senior QA Automation Engineer (E2E run 6 Dec) only, as its hiring owner, once they accept.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Nothing changes until you confirm.')).toBeTruthy();
  });

  it('Confirm is the only write, and stays disabled until the form is complete', async () => {
    const v = view();
    show(v);
    await userEvent.click(screen.getByRole('button', { name: 'Invite' }));
    expect(v.onConfirm).toHaveBeenCalledOnce();
    cleanup();
    show(view({ canConfirm: false }));
    expect((screen.getByRole('button', { name: 'Invite' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('with email on, says it was emailed', () => {
    show(view({ open: false, emailed: 'huda@example.com' }), true);
    expect(screen.getByText('Invitation emailed to huda@example.com.')).toBeTruthy();
  });
});

describe('Scenario: Email is off', () => {
  it('shows the single-use link once, and the header offers "Copy the link again"', async () => {
    const v = view({
      open: false,
      link: {
        email: 'huda@example.com',
        expiresAt: '2026-12-13T09:00:00Z',
        path: '/invite?token=x',
        url: 'https://credalent.example/invite?token=x',
        copied: null,
        onCopy: vi.fn(),
      },
    });
    show(v, false, INVITATION);
    expect(screen.getByRole('textbox', { name: 'Invitation link' })).toHaveProperty(
      'value',
      'https://credalent.example/invite?token=x',
    );
    expect(screen.getByText(/Shown once\. Send it to huda@example\.com yourself/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Copy the link again' }));
    expect(v.onCopyAgain).toHaveBeenCalledWith(INVITATION);
  });

  it('says so when the dialog is opened where email is off', () => {
    show(view());
    expect(
      screen.getByText('Credalent does not send email here: you get a single-use link to send them yourself.'),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy the link again' })).toBeNull();
  });
});
