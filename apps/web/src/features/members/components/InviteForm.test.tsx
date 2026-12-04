// @vitest-environment jsdom
import { intlConfig } from '@credalent/i18n';
import { IntlProvider } from '@credalent/i18n/react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { initialInviteState } from '../domain/members.ts';
import { InviteForm } from './InviteForm.tsx';

// AIV-P1-205: the invite form with outbound email on and off, and the single-use link panel. Synthetic cast only.
afterEach(cleanup);

let intl: Awaited<ReturnType<typeof intlConfig>>;
beforeAll(async () => {
  intl = await intlConfig('en', 'Asia/Dubai');
});

const URL = 'https://credalent.example/invite?token=0190d4a2-0000-7000-8000-000000000001.secret';
// The form's `role` is a workspace role, not an ARIA one: passed in a spread so jsx-a11y does not read it as ARIA.
const workspaceRole = { role: 'hiring_owner' } as const;
const renderForm = (outbound: boolean, link: Parameters<typeof InviteForm>[0]['link'] = null) =>
  render(
    <IntlProvider {...intl}>
      <InviteForm
        action={vi.fn()}
        state={initialInviteState}
        pending={false}
        {...workspaceRole}
        onRoleChange={vi.fn()}
        showPicker={false}
        jobs={[]}
        clients={null}
        outbound={outbound}
        link={link}
      />
    </IntlProvider>,
  );

describe('Scenario: The invitation form is shown with outbound off', () => {
  it('offers one primary button, "Create invitation link", and no "invitations are off" line', () => {
    renderForm(false);
    expect(screen.getByRole('heading', { name: 'Invite someone' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create invitation link' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Send invitation' })).toBeNull();
    expect(screen.queryByText(/Invitations are off/)).toBeNull();
  });

  it('with outbound on it still reads "Send invitation"', () => {
    renderForm(true);
    expect(screen.getByRole('button', { name: 'Send invitation' })).toBeTruthy();
  });
});

describe('Scenario: Creating an invitation shows a single-use link once', () => {
  it('shows the link with Copy, focused, and says Credalent did not email it', async () => {
    const onCopy = vi.fn();
    renderForm(false, {
      email: 'hassan@example.com',
      expiresAt: '2026-12-07T09:00:00Z',
      url: URL,
      copied: 'copied',
      onCopy,
    });
    const field = screen.getByLabelText('Invitation link');
    expect((field as HTMLInputElement).value).toBe(URL);
    expect(document.activeElement).toBe(field);
    expect(
      screen.getByText(
        /^Shown once\. Send it to hassan@example\.com yourself\. Credalent has not emailed it\. It expires on /,
      ),
    ).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }));
    expect(onCopy).toHaveBeenCalledOnce();
    expect(screen.getByText('Link copied.')).toBeTruthy();
  });
});
