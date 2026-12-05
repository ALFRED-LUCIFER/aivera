import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-021 J2 step: the Inbox. Rania's workspace "Inbox Co" (seed.ts) has the Inbox artboard's applicants on five
// jobs with their first passes, and 24 synthetic applicants the worker has not reached: 31 people from 38 arrivals and
// 5 sources, Tarek Mansour and Youssef Aziz (the same CV to all five jobs) in more than one job. No other spec adds to
// it. The artboard's figures (212, 181) are the demo's; the fold's rules are unit-tested in
// features/inbox/domain/inbox.test.ts.
const RANIA = 'rania.inbox@example.com';

const views = (page: Page) => page.getByRole('radiogroup', { name: 'Views' });
const personRow = (page: Page, name: string) =>
  page.getByRole('row').filter({ has: page.getByText(name, { exact: true }) });
// The first cell is the Select checkbox (AIV-P1-023); the person's name leads the second.
const names = (page: Page) => page.getByRole('row').locator('td:nth-child(2) > span:first-child');

test('Scenario: Header and views: opened from the sidebar, with its count', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Inbox 5' }).click();
  await expect(page).toHaveURL(/\/app\/inbox$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  await expect(
    page.getByText(
      /^New applications that have not been assessed yet\. 38 since \w+ from 5 sources, merged into 31 people. 2 of them applied to more than one of your jobs\.$/,
    ),
  ).toBeVisible();
  await expect(views(page).getByRole('radio')).toHaveCount(6);
  for (const name of [
    'Worth your time today 5',
    'Needs evidence 3',
    'CV needs a look 0',
    'Applied to several jobs 2',
    'Already submitted 1',
    'Everyone 31',
  ])
    await expect(views(page).getByRole('radio', { name })).toBeVisible();
  await expect(views(page).getByRole('radio', { name: 'Everyone 31' })).toBeChecked();
  await expect(page.getByRole('link', { name: 'Import candidates' })).toHaveAttribute('href', '/app/jobs');
});

test('Scenario: A row shows what the first pass rests on', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox');
  const fatima = personRow(page, 'Fatima Al Hammadi');
  await expect(fatima).toContainText('LinkedIn');
  await expect(fatima).toContainText('Referral');
  await expect(fatima).toContainText('QA Automation Engineer1 job');
  await expect(fatima).toContainText('3 of 3must-haves backed');
  // Only the quoted phrase carries the highlighter, with its hidden "cited evidence" word; the rest of the line does not.
  await expect(fatima.locator('mark')).toHaveText('cited evidence 148 of 171 test cases');
  await expect(fatima).toContainText('148 of 171 test cases in checkout-e2e are hers.');
  await expect(fatima.getByRole('link', { name: 'Assess fully' })).toHaveAttribute(
    'href',
    /^\/app\/candidates\/[0-9a-f-]+\?job=[0-9a-f-]+$/,
  );
  // Several jobs: one row, under the strongest first pass.
  await expect(personRow(page, 'Youssef Aziz')).toHaveCount(1);
  await expect(personRow(page, 'Youssef Aziz')).toContainText('Staff Backend Engineer5 jobs · best fit shown');
});

// AIV-P1-022: the flags. The seed's jobs all have approved guides; best fit among them is unit-tested (inbox.test.ts).
test('Scenario: Several jobs, best fit shown, and already submitted: flags with icons and words', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox');
  const tarek = personRow(page, 'Tarek Mansour');
  await expect(tarek).toContainText('Staff Backend Engineer2 jobs · best fit shown');
  await expect(tarek.getByText('Applied to 2 jobs').locator('svg')).toHaveAttribute('aria-hidden', 'true');
  const youssef = personRow(page, 'Youssef Aziz');
  await expect(youssef).toContainText('Applied to 5 jobs');
  const anna = personRow(page, 'Anna Schmidt');
  await expect(anna.getByText('Already submitted, 3 Nov').locator('svg')).toHaveAttribute('aria-hidden', 'true');
  await expect(anna.getByRole('link', { name: 'Check before acting' })).toBeVisible();
  await views(page).locator('label', { hasText: 'Already submitted' }).click();
  await expect(names(page)).toHaveText(['Anna Schmidt']);
});

// AIV-P1-022: Youssef sent one CV (one hash) to all five jobs, and his first pass found nothing but that CV.
test('Scenario: Same CV to five roles', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox');
  const youssef = personRow(page, 'Youssef Aziz');
  await expect(youssef).toContainText('Staff Backend Engineer5 jobs · best fit shown');
  await expect(youssef).toContainText('The same CV sent to all five jobs. Nothing to inspect yet.');
  // Tarek's two applications share a CV too, but his line cites evidence, so it stays as it is.
  await expect(personRow(page, 'Tarek Mansour')).not.toContainText('The same CV');
});

test('Scenario: Strongest first, nobody rejected: Show more loads the next 25', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox?view=needsEvidence');
  // Kept in the URL; back to Everyone by keyboard: one Tab stop, the arrow keys choose.
  await expect(views(page).getByRole('radio', { name: 'Needs evidence 3' })).toBeChecked();
  await views(page).getByRole('radio', { name: 'Needs evidence 3' }).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await expect(views(page).getByRole('radio', { name: 'Everyone 31' })).toBeChecked();
  await expect(page).toHaveURL(/\/app\/inbox$/);

  await expect(names(page)).toHaveCount(25);
  await expect(names(page).first()).toHaveText(/Fatima Al Hammadi|Tarek Mansour/);
  await expect(names(page).nth(5)).toHaveText('Paolo Garcia');
  await expect(page.getByText('First pass not run yet').first()).toBeVisible();
  await expect(
    page.getByText(
      'Showing 25 of 31, strongest first pass at the top. The first pass orders your attention. Nobody is rejected automatically.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(names(page)).toHaveCount(31);
  await expect(page.getByRole('button', { name: 'Show more' })).toHaveCount(0);
  await expect(page.getByText(/^Showing 31 of 31,/)).toBeVisible();
});

test('Scenario: Needs evidence: Paolo Garcia, 0 of 3, "Request evidence"', async ({ page }) => {
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox');
  // The radio itself is visually hidden inside its tab: a pointer clicks the tab.
  await views(page).locator('label', { hasText: 'Needs evidence' }).click();
  await expect(views(page).getByRole('radio', { name: 'Needs evidence 3' })).toBeChecked();
  await expect(page).toHaveURL(/\/app\/inbox\?view=needsEvidence$/);
  await expect(names(page)).toHaveText(['Mark Reyes', 'Paolo Garcia', 'Youssef Aziz']);
  const paolo = personRow(page, 'Paolo Garcia');
  await expect(paolo).toContainText('0 of 3must-haves backed');
  await expect(paolo).toContainText('CV only. Every must-have rests on a claim.');
  await expect(paolo.getByRole('link', { name: 'Request evidence' })).toBeVisible();
});

test('Scenario: Empty inbox', async ({ page }) => {
  // Nadia's workspace has no jobs (seed.ts).
  await signIn(page, { email: 'nadia@example.com' });
  await page.goto('/app/inbox');
  await expect(page.getByText('Nothing new. Applications appear here as they arrive.')).toBeVisible();
  await expect(page.getByRole('radio')).toHaveCount(0);
});

// Isolation is also proven on PostgreSQL (tests/integration intake.test.ts, assessment-worker.test.ts).
test("Scenario: Another workspace's applicants never show", async ({ page }) => {
  // AP's workspace "Demo" has new applications of its own (the Senior AI Engineer cast, seed.ts), none of Inbox Co's.
  await signIn(page, { email: 'ap@example.com' });
  await page.goto('/app/inbox');
  await expect(views(page)).toBeVisible();
  await expect(personRow(page, 'Fatima Al Hammadi')).toHaveCount(0);
  await page.context().clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: RANIA });
  await page.goto('/app/inbox');
  // Everyone counts Inbox Co's 31 alone, and none of Demo's people is listed.
  await expect(views(page).getByRole('radio', { name: 'Everyone 31' })).toBeVisible();
  await page.getByRole('button', { name: 'Show more' }).click();
  await expect(names(page)).toHaveCount(31);
  for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Daniel Novak'])
    await expect(personRow(page, name), name).toHaveCount(0);
});

// SAFETY: mutation check: changed the inbox entry's capability to member -> this test failed (the Inbox opened)
test('an interviewer cannot open the Inbox: not found, and no link in the sidebar', async ({ page }) => {
  await signIn(page, { email: 'noor.panel@example.com' });
  await expect(page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Inbox/ })).toHaveCount(0);
  await page.goto('/app/inbox');
  await expect(page.getByRole('heading', { level: 1, name: 'We could not find that page.' })).toBeVisible();
});

for (const theme of themes) {
  test(`axe passes on the Inbox, populated and empty (${theme})`, async ({ page, context }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: 'http://localhost:3200' }]);
    await signIn(page, { email: RANIA });
    await page.goto('/app/inbox');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(personRow(page, 'Fatima Al Hammadi')).toBeVisible();
    await expectAccessible(page);
    await context.clearCookies({ name: '__Host-credalent-session' });
    await signIn(page, { email: 'nadia@example.com' });
    await page.goto('/app/inbox');
    await expect(page.getByText('Nothing new. Applications appear here as they arrive.')).toBeVisible();
    await expectAccessible(page);
  });
}

// AIV-P1-023 J2 step: act on selections, after a preview. Last in the file: it moves synthetic applicants 22 to 24 out
// of Inbox Co, and every count above assumes they are still there. Fatima and Tarek's own move, the audit, the 403 and
// the partial failure are proven on PostgreSQL (tests/integration/src/choose-for-interview.test.ts).
// No retry: the first attempt moves its applicants, so a retry could only fail on their absence and hide the real error.
test.describe('Inbox bulk actions', () => {
  test.describe.configure({ retries: 0 });

  test('Scenario: select, preview, Cancel changes nothing, then Assess fully and Add to talent pool', async ({
    page,
  }) => {
    await signIn(page, { email: RANIA });
    await page.goto('/app/inbox');
    const bar = page.getByRole('region', { name: 'Bulk actions' });
    await expect(bar).toHaveCount(0);
    const preview = (title: RegExp) => page.locator('section', { has: page.getByRole('heading', { name: title }) });

    // Cancel changes nothing, and the selection stays.
    await page.getByRole('checkbox', { name: 'Select Fatima Al Hammadi' }).check();
    await bar.getByRole('button', { name: 'Assess fully' }).click();
    await expect(preview(/^Assess 1 person fully/)).toContainText('Nothing changes until you confirm.');
    await expect(bar.getByRole('button', { name: /reject|decline/i })).toHaveCount(0);
    await expectAccessible(page);
    await preview(/^Assess 1 person fully/)
      .getByRole('button', { name: 'Cancel' })
      .click();
    await expect(page.getByRole('checkbox', { name: 'Select Fatima Al Hammadi' })).toBeChecked();
    await page.getByRole('checkbox', { name: 'Select Fatima Al Hammadi' }).uncheck();
    await expect(bar).toHaveCount(0);

    // Assess fully: both leave the Inbox once confirmed.
    for (const name of ['Synthetic applicant 24', 'Synthetic applicant 23'])
      await page.getByRole('checkbox', { name: `Select ${name}` }).check();
    await bar.getByRole('button', { name: 'Assess fully' }).click();
    const assess = preview(/^Assess 2 people fully for their best-fit job\. Nothing is sent to them\.$/);
    await expect(assess).toContainText('Synthetic applicant 24');
    await assess.getByRole('button', { name: 'Assess fully' }).click();
    await expect(page.getByText('2 people moved to full assessment.')).toBeVisible();
    await expect(personRow(page, 'Synthetic applicant 24')).toHaveCount(0);
    await expect(personRow(page, 'Synthetic applicant 23')).toHaveCount(0);
    await expect(bar).toHaveCount(0);

    // Add to talent pool: he leaves the Inbox, and nothing is sent.
    await page.getByRole('checkbox', { name: 'Select Synthetic applicant 22' }).check();
    await bar.getByRole('button', { name: 'Add to talent pool' }).click();
    const pool = preview(/^1 person leaves the Inbox and joins the talent pool/);
    await expect(pool).toContainText('They are not contacted.');
    await pool.getByRole('button', { name: 'Add to talent pool' }).click();
    await expect(page.getByText('1 person moved to the talent pool.')).toBeVisible();
    await expect(personRow(page, 'Synthetic applicant 22')).toHaveCount(0);
  });
});
