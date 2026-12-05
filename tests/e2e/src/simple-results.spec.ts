import type { Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-263: Results in Simple mode (board S.3) on the seeded Senior AI Engineer job, as AP, admin of "Demo"
// (seed.ts). The thresholds and tie rules are unit-tested (features/ranking/domain/simple.test.ts) and the page's
// scenarios component-tested (Ranking.test.tsx); this spec proves them in the browser: the keyboard path, axe in both
// themes, and that no candidate name reaches a URL. Synthetic cast only.
const AP = 'ap@example.com';

async function openResults(page: Page) {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  return page.getByRole('table', { name: 'Ranked candidates' });
}

test('Scenario: the counts, the top 3 and everyone best first, with no verdict word', async ({ page }) => {
  await signIn(page, { email: AP });
  await openResults(page);
  const counts = page.getByRole('region', { name: 'At a glance' });
  await expect(counts).toContainText('CVs analysed8');
  await expect(counts).toContainText('Ready to interview0');
  // Sara, Arjun and Huda: strong matches with little of them independently checked (seed.ts).
  await expect(counts).toContainText('Verify first3');
  await expect(counts).toContainText('Best match');
  const top = page.getByRole('region', { name: 'Your top 3' });
  await expect(top.getByRole('heading', { level: 3 })).toHaveText(['Sara Al Qahtani', 'Arjun Menon', 'Tarek Mansour']);
  // Sara (68) is strictly ahead of Arjun (64): she is the top pick, named in words beside the highlight.
  await expect(top.getByText('#1 · Top pick')).toBeVisible();
  await expect(top.getByRole('img', { name: '68 of 100 backed by evidence · up to 84 if claims hold' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Everyone, best first' })).toBeVisible();
  await expect(page.getByText(/Unlikely fit/)).toHaveCount(0);
});

test('Scenario: a bucket narrows the list, keeps each rank, and "All" brings everyone back', async ({ page }) => {
  await signIn(page, { email: AP });
  const table = await openResults(page);
  const rows = table.getByRole('row').filter({ has: page.getByRole('cell') });
  await expect(rows).toHaveCount(7);
  // One Tab stop; the arrow keys move and select (All, Interview, Verify first, …), wrapping at the ends.
  await page.getByRole('radio', { name: /^All/ }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: /^Interview/ })).toBeChecked();
  // Nobody is in it on the seeded job: no row is a candidate's.
  await expect(table).not.toContainText('Verify first');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: /^Verify first/ })).toBeChecked();
  // Each keeps their overall rank: Huda is #4, after Tarek, who is not in this bucket.
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0)).toContainText('1Sara Al Qahtani');
  await expect(rows.nth(1)).toContainText('2Arjun Menon');
  await expect(rows.nth(2)).toContainText('4Huda Al Mansoori');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: /^Needs more evidence/ })).toBeChecked();
  for (const row of await rows.all()) await expect(row).toContainText('Needs more evidence');
  await page.keyboard.press('ArrowRight');
  await expect(rows).toHaveCount(7);
});

test('Scenario: the side panel follows the keyboard, and no URL carries a name', async ({ page }) => {
  await signIn(page, { email: AP });
  const table = await openResults(page);
  const panel = page.getByRole('region', { name: 'Selected' });
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText('Sara Al Qahtani');
  await table.getByRole('button', { name: /^64% match, Arjun Menon: 64 of 100/ }).focus();
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('heading', { level: 3 })).toHaveText('Arjun Menon');
  await expect(panel).toContainText('#2 of 8');
  await expect(table.getByRole('button', { name: /^64% match, Arjun Menon: 64 of 100/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Each skill bar is named in words: proven, from the CV and the need.
  await expect(panel.getByRole('img', { name: /: \d proven, .*need \d$/ }).first()).toBeVisible();
  // Each dot names itself; those with no verified figure yet are counted, never silently left out.
  const chart = page.getByRole('region', { name: 'Match against proof' });
  await expect(chart.getByRole('img', { name: /^Arjun Menon: 64% match, \d+% verified$/ })).toBeVisible();
  await expect(chart).toContainText('3 candidates have no verified share yet and are not plotted.');
  // The same figures as a table, opened by keyboard.
  await chart.locator('summary').focus();
  await page.keyboard.press('Enter');
  await expect(chart.getByRole('row', { name: /Sara Al Qahtani.*68%.*0%/ })).toBeVisible();
  for (const href of await page.getByRole('link').evaluateAll((links) => links.map((l) => l.getAttribute('href'))))
    expect(href ?? '').not.toMatch(/Sara|Arjun|Menon|Qahtani/);
});

test('Scenario: "Invite to interview" changes nothing until a person confirms', async ({ page }) => {
  await signIn(page, { email: AP });
  await openResults(page);
  await page
    .getByRole('region', { name: 'Your top 3' })
    .getByRole('button', { name: 'Invite to interview, Tarek Mansour' })
    .click();
  const note = page.getByText('Nothing changes until you confirm.');
  await expect(note).toBeVisible();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(note).toBeHidden();
  // Nothing changed: Tarek is still a new application, after a reload too.
  await page.reload();
  const tarek = page
    .getByRole('table', { name: 'Ranked candidates' })
    .getByRole('row')
    .filter({ hasText: 'Tarek Mansour' });
  await expect(tarek).toContainText('Tarek MansourNew');
});

for (const theme of themes) {
  test(`axe passes on Simple mode Results (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openResults(page);
    const chart = page.getByRole('region', { name: 'Match against proof' });
    await expect(chart.getByRole('img').first()).toBeVisible();
    // With the table alternative open, so axe reads the dots, the zones and the table in this theme.
    await chart.locator('summary').click();
    await expect(chart.getByRole('table')).toBeVisible();
    await expectAccessible(page);
  });
}
