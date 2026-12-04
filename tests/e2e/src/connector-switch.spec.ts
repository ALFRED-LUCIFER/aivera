import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import type { BrowserContext, Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, primaryButtons, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-227, a J1 step: the admin of "Meridian Talent" turns ChatGPT and Claude on in Settings > Integrations, after a
// preview that says what leaves the UAE and what never does, with a reason; the row then says "On" and the audit log
// has the change. A recruiter reads the row only. Its own workspace, so no other spec's pages change. Serial: the
// accessibility runs see the connector off, before it is turned on.
test.describe.configure({ mode: 'serial' });

let admin: string;
let recruiter: string;
let workspaceId: string;
let name: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  admin = `ayesha+connector-${stamp}@example.com`;
  recruiter = `zaid+connector-${stamp}@example.com`;
  name = `Meridian Talent ${stamp}`;
  ({ workspaceId } = await approvedWorkspace(admin, name));
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const recruiterId = await syntheticUser(db, recruiter);
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${workspaceId}, ${recruiterId}, 'recruiter', 'active')`,
      ),
    );
  } finally {
    await db.$client.end();
  }
});

/** The connector's audit entries, read in this spec's workspace. */
async function audited() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => [
      ...(await tx.execute<{ action: string; actor_type: string; note: string; occurred_at: string }>(
        sql`select action, actor_type, note, occurred_at from audit.entry where action like 'workspace.connector_%'`,
      )),
    ]);
  } finally {
    await db.$client.end();
  }
}

async function open(page: Page, context: BrowserContext, baseURL: string | undefined, email: string, theme = 'light') {
  await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
  await signIn(page, { email });
  await page.goto('/app/settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Integrations' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Integrations' })).toBeVisible();
}

/** The row's state: the word beside its icon ("On" or "Off"). */
const state = (page: Page, word: 'On' | 'Off') => page.getByRole('main').getByText(word, { exact: true });
const turnOn = (page: Page) => page.getByRole('button', { name: 'Turn on' });
const dialog = (page: Page) => page.getByRole('dialog', { name: `Preview: turn on ChatGPT and Claude for ${name}` });

for (const theme of themes)
  test(`Scenario: The row is accessible in both themes, and the switch works by keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL, admin, theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByText(/^Recruiters use Credalent from ChatGPT or Claude\./)).toBeVisible();
    await expect(state(page, 'Off')).toBeVisible();
    await expect(primaryButtons(page)).toHaveCount(0);
    await expectAccessible(page);
    // Keyboard: the switch takes focus and Enter opens the preview, which starts on Cancel; Escape closes it and focus
    // returns to the switch. Retried until React has hydrated: before that Enter reaches no handler.
    await expect(async () => {
      await turnOn(page).focus();
      await page.keyboard.press('Enter');
      await expect(dialog(page)).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(dialog(page).getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(dialog(page)).toBeHidden();
    await expect(turnOn(page)).toBeFocused();
    expect(await audited()).toEqual([]);
  });

test('Scenario: The admin turns it on after a preview', async ({ page, context, baseURL }) => {
  await open(page, context, baseURL, admin);
  await expect(async () => {
    await turnOn(page).click();
    await expect(dialog(page)).toBeVisible({ timeout: 1000 });
  }).toPass();
  const preview = dialog(page);
  await expect(preview.getByText(/^What leaves the UAE when a recruiter asks for it: job details/)).toBeVisible();
  await expect(preview.getByText(/^What never leaves: contact details, CVs, files/)).toBeVisible();
  await expect(
    preview.getByText(`Once on, every member of ${name} can connect their own ChatGPT or Claude`, { exact: false }),
  ).toBeVisible();
  await expect(preview.getByRole('link', { name: 'Read the privacy policy' })).toHaveAttribute('href', '/privacy');
  await expect(preview.getByText('Nothing changes until you confirm.')).toBeVisible();

  // Confirm with no reason writes nothing and says so.
  await preview.getByRole('button', { name: 'Turn on' }).click();
  await expect(preview.getByRole('alert')).toHaveText('Enter a reason.');
  expect(await audited()).toEqual([]);

  // The confirm by keyboard: the reason, then Enter on "Turn on".
  await preview.getByLabel('Reason').fill('Pilot recruiters asked for it');
  await preview.getByRole('button', { name: 'Turn on' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview).toBeHidden();
  await expect(state(page, 'On')).toBeVisible();
  // "On" travels with its icon, never colour alone.
  await expect(state(page, 'On').locator('svg[aria-hidden="true"]')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Turn off' })).toBeVisible();
  const entries = await audited();
  expect(entries.map(({ action, actor_type, note }) => ({ action, actor_type, note }))).toEqual([
    { action: 'workspace.connector_enabled', actor_type: 'user', note: 'Pilot recruiters asked for it' },
  ]);
  expect(Date.parse(entries[0]?.occurred_at ?? '')).not.toBeNaN();

  await page.reload();
  await expect(state(page, 'On')).toBeVisible();
});

test('a recruiter sees whether it is on, read-only, with no switch', async ({ page, context, baseURL }) => {
  await open(page, context, baseURL, recruiter);
  await expect(state(page, 'On')).toBeVisible();
  await expect(page.getByText('Only an admin can turn this on or off.')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Turn (on|off)$/ })).toHaveCount(0);
});
