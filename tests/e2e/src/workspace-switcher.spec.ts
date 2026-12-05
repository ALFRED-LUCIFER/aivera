import { expect, test, type Page } from '@playwright/test';
import { expectAccessibleInBothThemes } from './a11y.ts';
import { signIn } from './auth.ts';

// AIV-P1-055, journey J1: switch workspace from the top bar. seed.ts: Yara Freelance is admin of "Yara Freelance" (her
// active workspace, one job "Analytics Engineer") and a recruiter at "Cedar Talent" (one job "Data Platform Engineer"). Each test leaves her in
// "Yara Freelance", so the spec reruns.
test.describe.configure({ mode: 'serial' });

const switcher = (page: Page, current: string) => page.getByRole('button', { name: `Switch workspace: ${current}` });
const menu = (page: Page) => page.getByRole('menu', { name: 'Your workspaces' });
/** Opens the menu, retried until React has hydrated the button. */
const openMenu = (page: Page, current: string) =>
  expect(async () => {
    if (!(await menu(page).isVisible())) await switcher(page, current).click();
    await expect(menu(page)).toBeVisible({ timeout: 500 });
  }).toPass();

test.beforeEach(async ({ page }) => {
  await signIn(page, { email: 'yara@example.com', name: 'Yara Freelance' });
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
});

test('Scenario: The switcher lists my workspaces, the current one selected; axe in light and dark', async ({
  page,
}) => {
  await openMenu(page, 'Yara Freelance');
  await expect(menu(page).getByRole('menuitemradio')).toHaveText([
    'Yara Freelance · Workspace admin',
    'Cedar Talent · Recruiter',
  ]);
  await expect(menu(page).getByRole('menuitemradio', { name: 'Yara Freelance · Workspace admin' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expectAccessibleInBothThemes(page);
});

test('Scenario: Switching changes what I see, and The switcher works from the keyboard', async ({ page }) => {
  const button = switcher(page, 'Yara Freelance');
  await openMenu(page, 'Yara Freelance'); // hydrated; then the keyboard path from the button
  await page.keyboard.press('Escape');
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(menu(page).getByRole('menuitemradio', { name: /^Yara Freelance/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu(page)).toBeHidden();
  await expect(button).toBeFocused();

  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(menu(page).getByRole('menuitemradio', { name: /^Cedar Talent/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(switcher(page, 'Cedar Talent')).toBeVisible();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();

  await page.goto('/app/jobs');
  await expect(page.getByRole('link', { name: 'Data Platform Engineer' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Analytics Engineer' })).toHaveCount(0);

  // Back to her own workspace: only its job.
  await openMenu(page, 'Cedar Talent');
  await menu(page)
    .getByRole('menuitemradio', { name: /^Yara Freelance/ })
    .click();
  await expect(switcher(page, 'Yara Freelance')).toBeVisible();
  await page.goto('/app/jobs');
  await expect(page.getByRole('link', { name: 'Analytics Engineer' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Data Platform Engineer' })).toHaveCount(0);
});

test('Scenario: One workspace, no switcher', async ({ page, context }) => {
  await context.clearCookies();
  await signIn(page);
  await expect(page.getByRole('banner').getByText('Demo Hiring Co', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Switch workspace/ })).toHaveCount(0);
});
