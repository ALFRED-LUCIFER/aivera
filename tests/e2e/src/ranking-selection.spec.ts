import { type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { AP, inDemo } from './demo.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-036, the J2 step: select candidates on the ranking and open the comparison, as AP, admin of "Demo" (seed.ts).
// The comparison page itself is compare.spec.ts (AIV-P1-047).

async function openRanking(page: Page) {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  // The rows have streamed in, so focus stays where it is put.
  await expect(table.getByRole('checkbox', { name: /^Select / })).toHaveCount(8);
  return table;
}
const bar = (page: Page) => page.getByRole('region', { name: 'Bulk actions' });
// A click before the page hydrates is lost; check() does nothing once the box is ticked, so it is safe to repeat.
const tick = (table: Awaited<ReturnType<typeof openRanking>>, name: string) =>
  expect(() => table.getByRole('checkbox', { name: `Select ${name}` }).check({ timeout: 1000 })).toPass();

test('Scenario: Compare three, by keyboard', async ({ page }) => {
  const table = await openRanking(page);
  await expect(bar(page)).toHaveCount(0);
  await table.getByRole('checkbox', { name: 'Select all 7 shown' }).focus();
  // The three top-ranked rows, one Tab and Space each (the name's link sits between two rows' boxes).
  for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Tarek Mansour']) {
    const box = table.getByRole('checkbox', { name: `Select ${name}` });
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(box).toBeFocused({ timeout: 250 });
    }).toPass();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
  }
  await expect(bar(page).getByRole('status')).toHaveText('3 selected');
  await expect(bar(page)).toContainText('Bulk actions always show a preview first.');
  // The URL carries opaque ids only, and the selection survives a reload.
  expect(new URL(page.url()).searchParams.get('selected')).toMatch(/^[0-9a-f-]{36}(,[0-9a-f-]{36}){2}$/);
  await page.reload();
  await expect(bar(page).getByRole('status')).toHaveText('3 selected');
  // Retried until the reloaded page has hydrated: Simple mode's summary and chart (AIV-P1-263) make it heavier.
  await expect(async () => {
    await bar(page).getByRole('button', { name: 'Compare' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]{36}\/compare\?ids=[0-9a-f-]{36}(,[0-9a-f-]{36}){2}$/, {
      timeout: 2000,
    });
  }).toPass();
  await expect(page.getByRole('heading', { level: 1, name: 'Compare candidates' })).toBeVisible();
});

// AIV-P1-047: Compare takes as many as the recruiter ticks, from two (owner decision 26 Nov 2026).
test('Scenario: Compare takes two or more, and the selection survives a filter', async ({ page }) => {
  const table = await openRanking(page);
  for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Tarek Mansour', 'Daniel Novak']) await tick(table, name);
  await expect(bar(page).getByRole('status')).toHaveText('4 selected');
  await expect(bar(page).getByRole('button', { name: 'Compare' })).toBeEnabled();
  await page.getByRole('searchbox', { name: 'Search candidates' }).fill('menon');
  await expect(bar(page).getByRole('status')).toHaveText('4 selected · 3 not shown in the table');
});

// AIV-P1-036 with AIV-P1-038/039: "Request evidence" on the selection opens the shared preview and sends nothing. Sara
// and Daniel each have open claims (evidence-request-preview and -send specs); another spec may have sent theirs, so
// sent requests are closed first and each opening drafts again.
for (const theme of themes)
  test(`Scenario: Request evidence previews first, and Cancel sends nothing (axe, ${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const people = ['Sara Al Qahtani', 'Daniel Novak'];
    const table = await openRanking(page);
    const jobId = new URL(page.url()).pathname.split('/')[3] ?? '';
    const requests = () =>
      inDemo((tx) =>
        tx.execute<{ status: string; emails: number }>(sql`select r.status, (select count(*)::int
          from notifications.message m where m.caused_by::text = r.id::text) as emails
        from evidence.request r join candidates.person p on p.id = r.candidate_id
        where p.display_name in (${people[0]}, ${people[1]}) and r.job_id = ${jobId} and r.status <> 'closed'`),
      );
    await inDemo((tx) =>
      tx.execute(sql`update evidence.request r set status = 'closed' from candidates.person p
      where p.id = r.candidate_id and p.display_name in (${people[0]}, ${people[1]}) and r.job_id = ${jobId}
        and r.status <> 'draft'`),
    );
    for (const name of people) await tick(table, name);
    await bar(page).getByRole('button', { name: 'Request evidence' }).click();
    const card = page.getByRole('region', { name: 'Preview: evidence requests to 2 people' });
    await expect(card.getByText('Not sent yet')).toBeVisible();
    await expect(card.getByRole('button', { name: 'Send 2 requests' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    await card.getByRole('button', { name: 'Cancel' }).click();
    await expect(card).toHaveCount(0);
    // Two drafts, nothing sent and no email queued.
    expect(await requests()).toEqual([
      { status: 'draft', emails: 0 },
      { status: 'draft', emails: 0 },
    ]);
  });

for (const theme of themes) {
  test(`axe passes on the ranking with the bulk bar open (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const table = await openRanking(page);
    await tick(table, 'Sara Al Qahtani');
    await expect(bar(page).getByRole('button', { name: 'Choose 2 or more to compare' })).toBeDisabled();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    await tick(table, 'Arjun Menon');
    await expect(bar(page).getByRole('button', { name: 'Compare' })).toBeEnabled();
    await expectAccessible(page);
  });
}
