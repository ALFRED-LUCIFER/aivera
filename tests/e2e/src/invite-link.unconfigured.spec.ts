import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-205, J1 step 4 with outbound email off, as on dev and in the pilot (the "unconfigured" app): Alex, admin of
// "Demo Hiring Co" (seed.ts), invites a hiring owner for "Applied AI Engineer" from Members and copies the single-use
// link; the invitee joins through it. Each run invites a new address, so reruns against one database do not collide.
// The module side (channel, reissue, audit, RLS, admin-only) is mutation-checked in tests/integration/workspaces.test.ts.

const MEMBERS = '/app/settings/members';
const INVALID = 'This invitation is no longer valid. Ask your workspace admin for a new one.';

const openMembers = async (page: Page) => {
  await signIn(page, { email: 'alex@example.com', name: 'Alex Recruiter' });
  await page.goto(MEMBERS);
  await expect(page.getByRole('heading', { level: 1, name: 'Members' })).toBeVisible();
};
const row = (page: Page, email: string) =>
  page.getByRole('table', { name: 'Members and open invitations' }).getByRole('row').filter({ hasText: email });

/** Invites `email` as hiring owner of Applied AI Engineer and returns the link shown once. */
async function createLink(page: Page, email: string): Promise<string> {
  const form = page.getByRole('region', { name: 'Invite someone' });
  await form.getByLabel('Email').fill(email);
  await form.getByLabel('Role', { exact: true }).selectOption({ label: 'Hiring owner' });
  await form.getByLabel('Job title').fill('Head of Engineering');
  await form.getByLabel('Applied AI Engineer').check();
  await form.getByRole('button', { name: 'Create invitation link' }).click();
  const field = form.getByRole('textbox', { name: 'Invitation link', exact: true });
  await expect(field).toHaveValue(/\/invite\?token=[^&]+$/);
  return field.inputValue();
}

test('Scenario: The invitation form is shown with outbound off', async ({ page }) => {
  await openMembers(page);
  const form = page.getByRole('region', { name: 'Invite someone' });
  await expect(form.getByRole('heading', { level: 2, name: 'Invite someone' })).toBeVisible();
  await expect(form.locator(':is(a, button).bg-action')).toHaveText(['Create invitation link']);
  await expect(page.getByText('Invitations are off during the pilot')).toHaveCount(0);
});

test('Scenarios: create a link, another email cannot use it, a new link replaces it, the invitee joins once', async ({
  page,
  browser,
  baseURL,
}) => {
  test.slow(); // Three people in three pages.
  const email = `hassan.link.${Date.now()}@example.com`;
  await openMembers(page);
  const first = await createLink(page, email);
  expect(first).not.toContain(email.split('@')[0]);
  await expect(
    page.getByText(`Shown once. Send it to ${email} yourself. Credalent has not emailed it.`, { exact: false }),
  ).toBeVisible();
  await expect(row(page, email).getByRole('cell').nth(3)).toHaveText('Link copied, not emailed');

  // Another email cannot use the link.
  const rami = await browser.newPage({ baseURL: baseURL ?? '' });
  await signIn(rami, { email: `rami.other.${Date.now()}@example.com` });
  // The accept page says so at once, with "Sign out" and no "Join".
  await rami.goto(first);
  await expect(rami.getByRole('button', { name: 'Join Demo Hiring Co' })).toHaveCount(0);
  await expect(
    rami.getByText(
      'This invitation was sent to another email address. Sign out, then open the link again and sign in with the address it was sent to.',
    ),
  ).toBeVisible();
  await rami.close();

  // A lost link is replaced and the old one stops working.
  await row(page, email)
    .getByRole('button', { name: `Make a new link for ${email}` })
    .click();
  const table = page.getByRole('region', { name: 'People in this workspace' });
  const field = table.getByRole('textbox', { name: 'Invitation link', exact: true });
  await expect(field).toHaveValue(/\/invite\?token=/);
  const second = await field.inputValue();
  expect(second).not.toBe(first);

  const invitee = await browser.newPage({ baseURL: baseURL ?? '' });
  await invitee.goto(first);
  await expect(invitee.getByText(INVALID)).toBeVisible();

  // The invitee joins with the matching email; the link is then spent.
  await signIn(invitee, { email });
  await invitee.goto(second);
  await invitee.getByRole('button', { name: 'Join Demo Hiring Co' }).click();
  await expect(invitee).toHaveURL(/\/app$/);
  await invitee.goto(second);
  await expect(invitee.getByText(INVALID)).toBeVisible();
  await invitee.close();

  await page.reload();
  await expect(row(page, email).getByRole('cell')).toHaveText([
    new RegExp(`${email.replace(/\./g, '\\.')}.*Head of Engineering`),
    'Hiring owner',
    'Applied AI Engineer',
    'Active',
    /Change role/,
  ]);
});

for (const theme of themes) {
  test(`axe passes on the link panel, and the keyboard reaches Copy (${theme})`, async ({ page, context, baseURL }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openMembers(page);
    const link = await createLink(page, `axe.link.${theme}.${Date.now()}@example.com`);
    // Focus lands on the link; one Tab reaches Copy.
    await expect(page.getByRole('textbox', { name: 'Invitation link', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Copy' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByText('Link copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await expectAccessible(page);
  });
}
