import { expect, test, type Page } from '@playwright/test';
import { seededInterviewLabels } from '../gulfDay.ts';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';
import { expectSharedHeader } from './pageHeader.ts';

// AIV-P2-002, journey J3: the Interviews list. AP's workspace "Demo" has four ongoing interviews and one completed on
// its Senior AI Engineer job, on days counted from the seed's run (seed.ts), so the day-relative labels come from
// seededInterviewLabels: a run across Gulf midnight reads the next day's (AIV-P1-149). Nadia's workspace has none.
const AP = 'ap@example.com';
const EMPTY =
  'No interviews yet. To choose candidates for interview, open a job’s ranking, tick them and choose “Choose for interview”.';

const row = (page: Page, candidate: string) => page.getByRole('row').filter({ hasText: candidate });

test('Scenario: Ongoing interviews', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  await expect(page.getByRole('heading', { level: 1, name: 'Interviews' })).toBeVisible();
  await expectSharedHeader(page, 'Interviews', null);
  // In #content: while the page streams in, loading.tsx's copy of the header is still in the document, hidden.
  await expect(page.locator('#content').getByText('Each interview exists to test specific evidence.')).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Ongoing 4' })).toBeChecked();
  await expect(page.getByRole('radio', { name: 'Completed 1' })).toBeVisible();
  // The sidebar count is the ongoing interviews.
  await expect(
    page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Interviews 4' }),
  ).toHaveAttribute('aria-current', 'page');

  // What is under way leads the list; then what is coming, soonest first; then the overdue scorecard.
  const table = page.getByRole('table', { name: 'Interviews' });
  await expect(table.locator('tbody tr td:first-child')).toHaveText([
    /^Daniel Novak/,
    /^Priya Nair/,
    /^Arjun Menon/,
    /^Huda Al Mansoori/,
  ]);
  await expect(row(page, 'Daniel Novak').getByRole('cell')).toHaveText([
    'Daniel NovakSenior AI Engineer',
    'Round 1',
    'You',
    seededInterviewLabels().daniel,
    'In progress',
    'Retrieval and evaluation, Cost and reliability',
    // AP may set the call's meeting link (AIV-P1-197).
    'Open scorecardAdd meeting link',
  ]);
  // Round 2 with another interviewer, on a later day at 11:00 in the workspace time zone. AP plans interviews, so the
  // row offers "Start interview" (AIV-P1-165 §12), and the seed stored its guide, so "Guide ready" sits beside it.
  await expect(row(page, 'Arjun Menon').getByRole('cell')).toHaveText([
    'Arjun MenonSenior AI Engineer',
    'Round 2',
    'Head of Engineering',
    /^\d{1,2} [A-Z][a-z]{2}, 11:00$/,
    'Scheduled',
    'Retrieval and evaluation',
    'Start interviewGuide readyAdd meeting link',
  ]);
  await expect(
    row(page, 'Arjun Menon').getByRole('button', { name: 'Start interview with Arjun Menon' }),
  ).toBeVisible();
  await expect(page.getByText('Guide ready')).toHaveCount(1);
  // AIV-P1-220: the link's name starts with the words it shows (WCAG 2.5.3), and it opens his scorecard with the guide.
  await row(page, 'Arjun Menon')
    .getByRole('link', { name: 'Guide ready: open the interview guide for Arjun Menon', exact: true })
    .click();
  await expect(page).toHaveURL(/\/app\/interviews\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('main')).toContainText('Arjun Menon');
  await expect(page.getByText('No open gaps. Use the structured questions for this round.')).toBeVisible();
});

test('Scenario: Overdue scorecard', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  const cells = row(page, 'Huda Al Mansoori').getByRole('cell');
  await expect(cells.nth(4)).toHaveText('Scorecard due');
  const { huda } = seededInterviewLabels();
  await expect(cells.nth(6)).toHaveText(`${huda}Add meeting link`);
  await expect(cells.nth(6).getByRole('link', { name: huda })).toHaveAttribute(
    'href',
    /^\/app\/interviews\/[0-9a-f-]+$/,
  );
});

// Where "Open scorecard" leads; scorecard.spec.ts (AIV-P2-004) follows the link.
test('Scenario: Open a scorecard (the link), by keyboard', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  const open = row(page, 'Daniel Novak').getByRole('link', { name: 'Open scorecard' });
  await expect(open).toHaveAttribute('href', /^\/app\/interviews\/[0-9a-f-]{36}$/);
  // Daniel's "Open scorecard", Arjun's "Guide ready" and Huda's overdue "Scorecard due, 2 days"; Daniel's row is first.
  await expect(page.getByRole('table', { name: 'Interviews' }).getByRole('link')).toHaveCount(3);
  // Tab moves on from the tabs into the table; when the table is wider than its box, the box is a stop on the way.
  await page.getByRole('radio', { name: 'Ongoing 4' }).focus();
  await page.keyboard.press('Tab');
  if (!(await open.evaluate((el) => el === document.activeElement))) await page.keyboard.press('Tab');
  await expect(open).toBeFocused();
});

test('Scenario: Completed tab and summary, by keyboard', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  await page.getByRole('radio', { name: 'Ongoing 4' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Completed 1' })).toBeChecked();
  const table = page.getByRole('table', { name: 'Interviews' });
  await expect(table.locator('tbody tr')).toHaveCount(1);
  const cells = row(page, 'Sara Al Qahtani').getByRole('cell');
  await expect(cells.nth(4)).toHaveText('Completed');
  // AIV-P2-096: AP plans interviews, and the job's plan has a Round 2.
  await expect(cells.nth(6)).toHaveText('Plan Round 2');
  // The count states its basis (AGENTS.md 1.7).
  await expect(page.getByText('1 interview completed with 1 person across 1 job so far.')).toContainText('Observed');
});

test('Scenario: Empty state', async ({ page }) => {
  await signIn(page, { email: 'nadia@example.com' });
  await page.goto('/app/interviews');
  await expect(page.getByText(EMPTY)).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Ongoing 0' })).toBeChecked();
  await expect(page.getByText(/so far\.$/)).toHaveCount(0);
  // No ongoing interview: the sidebar shows no count.
  await expect(
    page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Interviews', exact: true }),
  ).toBeVisible();
});

// Daniel's interview is real, in AP's workspace: Nadia, in her own, gets the same 404 as for an id that never existed
// (the contract's `getScorecard` returns null for it, tested on PostgreSQL in tests/integration/src/interviews.test.ts).
test("Scenario: Another workspace's interviews are not reachable", async ({ page, context }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  const theirs = await row(page, 'Daniel Novak').getByRole('link', { name: 'Open scorecard' }).getAttribute('href');
  expect(theirs).toMatch(/^\/app\/interviews\/[0-9a-f-]{36}$/);
  expect((await page.goto(theirs ?? ''))?.status()).toBe(200);
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'nadia@example.com' });
  for (const path of [theirs ?? '', '/app/interviews/0190d4a2-0000-7000-8000-00000000beef', '/app/interviews/daniel']) {
    expect((await page.goto(path))?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: 'We could not find that page.' })).toBeVisible();
  }
});

// AIV-P1-220: the ongoing view includes Arjun's "Guide ready" beside "Start interview" (seed.ts).
// SAFETY: mutation check: restored guideReadyFor "Open the interview guide for {name}" -> this test failed with
// label-content-name-mismatch in light and dark
for (const theme of themes) {
  test(`axe passes on Interviews: ongoing, completed and empty (${theme})`, async ({ page, context }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: 'http://localhost:3200' }]);
    await signIn(page, { email: AP });
    await page.goto('/app/interviews');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('radio', { name: 'Ongoing 4' })).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('radio', { name: 'Ongoing 4' }).focus();
    await page.keyboard.press('ArrowRight');
    await expect(row(page, 'Sara Al Qahtani')).toBeVisible();
    await expectAccessible(page);
    await context.clearCookies({ name: '__Host-credalent-session' });
    await signIn(page, { email: 'nadia@example.com' });
    await page.goto('/app/interviews');
    await expect(page.getByText(EMPTY)).toBeVisible();
    await expectAccessible(page);
  });
}
