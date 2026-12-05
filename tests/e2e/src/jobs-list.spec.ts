import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-006: AP's workspace "Demo" has the five demo jobs (seed.ts); Nadia's workspace has none. Not Alex's
// "Demo Hiring Co", where the add-job spec adds jobs.
const AP = 'ap@example.com';

const row = (page: Page, title: string) =>
  page.getByRole('row').filter({ has: page.getByRole('link', { name: title }) });

test('Scenario: The seeded workspace shows five jobs', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  // AIV-P1-283: "Needs your action" counts My desk's cards for these jobs, at least the draft scoring guide to approve;
  // other specs on this database add more.
  for (const name of ['All 5', /^Needs your action [1-9]\d*$/, 'Scoring guide not approved 1'])
    await expect(page.getByRole('radio', { name })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
  await expect(page.getByText('Every job runs on an approved scoring guide:', { exact: false })).toBeVisible();

  const sae = row(page, 'Senior AI Engineer');
  await expect(sae).toContainText('Engineering · DIFC, Dubai');
  await expect(sae.getByRole('cell')).toHaveText([
    'Senior AI EngineerEngineering · DIFC, Dubai',
    'Head of Engineering',
    // AIV-P1-283: the job header's current step; Round 1's interviews are under way (seed.ts).
    /^Round \d$/,
    // A count shows its basis; before anything is assessed it is a bare "0" (AIV-P1-165).
    /^(0|\d+Observed)$/,
    // AIV-P1-283: the assessed candidates with a backed competency, observed; none assessed is "Not yet available".
    /^(Not yet available|\d+ of \d+Observed)$/,
    'Approved',
    // AIV-P1-165 "The next action is the button": for an admin or recruiter, an approved job's is "Add CVs".
    'Add CVs',
  ]);
  await expect(sae.getByRole('link', { name: 'Senior AI Engineer' })).toHaveAttribute(
    'href',
    /^\/app\/jobs\/[0-9a-f-]+\/candidates$/,
  );
  await expect(sae.getByRole('link', { name: 'Add CVs' })).toHaveAttribute('href', /^\/app\/jobs\/[0-9a-f-]+\/import$/);
});

test('Scenario: A job without an approved scoring guide is not assessed', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await expect(row(page, 'Senior Product Designer').getByRole('cell')).toHaveText([
    'Senior Product DesignerDesign · Abu Dhabi',
    'Design Director',
    // AIV-P1-283: the job header's current step, not the stored "Writing the scoring guide".
    'Job and scoring guide',
    // AIV-P1-165: a zero count is "0", with no "Observed" chip.
    '0',
    'Starts after scoring guide approval',
    'Draft, needs approval',
    'Approve the scoring guide',
  ]);
  await expect(
    row(page, 'Senior Product Designer').getByRole('link', { name: 'Approve the scoring guide' }),
  ).toHaveAttribute('href', /\/rubric$/);
  await expect(
    row(page, 'Senior Product Designer').getByRole('link', { name: 'Senior Product Designer' }),
  ).toHaveAttribute('href', /\/rubric$/);
});

// mutation check: made the rubricNotApproved filter match every row -> this test failed (the tab read "Scoring guide not approved 5")
test('Scenario: Filter to rubrics not approved, by keyboard, kept in the URL', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await expect(page.getByRole('radio', { name: 'All 5' })).toBeChecked();
  await page.getByRole('link', { name: 'Add a job' }).focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('radio', { name: 'All 5' })).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('radio', { name: 'Scoring guide not approved 1' })).toBeChecked();
  await expect(page).toHaveURL(/\?filter=rubricNotApproved$/);
  const links = page.getByRole('table', { name: 'Jobs' }).getByRole('link');
  await expect(links).toHaveText(['Senior Product Designer', 'Approve the scoring guide']);
  await page.reload();
  await expect(links).toHaveText(['Senior Product Designer', 'Approve the scoring guide']);
  // Tab moves on from the tabs into the table, to the job's link.
  await page.getByRole('radio', { name: 'Scoring guide not approved 1' }).focus();
  await page.keyboard.press('Tab');
  await expect(links.first()).toBeFocused();
});

test('Scenario: Empty workspace', async ({ page }) => {
  await signIn(page, { email: 'nadia@example.com' });
  await page.goto('/app/jobs');
  await expect(page.getByText('No jobs yet. Add a job to define what it needs.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Add a job' })).toHaveAttribute('href', '/app/jobs/new');
  await expect(page.getByRole('radio')).toHaveCount(0);
});

for (const theme of themes) {
  test(`axe passes on Jobs, populated and empty (${theme})`, async ({ page, context }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: 'http://localhost:3200' }]);
    await signIn(page, { email: AP });
    await page.goto('/app/jobs');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('radio', { name: 'All 5' })).toBeVisible();
    await expectAccessible(page);
    await expect(page).toHaveScreenshot(`jobs-list-${theme}.png`, { fullPage: true });
    await context.clearCookies({ name: '__Host-credalent-session' });
    await signIn(page, { email: 'nadia@example.com' });
    await page.goto('/app/jobs');
    await expect(page.getByText('No jobs yet. Add a job to define what it needs.')).toBeVisible();
    await expectAccessible(page);
  });
}

// AIV-P1-283 "A hiring owner sees only granted jobs": Head of Engineering is granted Senior AI Engineer, and their row
// reads the same stage as AP's.
test('Scenario: A hiring owner sees their granted jobs with the same stage', async ({ page, context }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  const stage = (p: Page) => row(p, 'Senior AI Engineer').getByRole('cell').nth(2);
  const recruiterSees = await stage(page).textContent();
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'head.engineering@example.com', name: 'Head of Engineering' });
  await page.goto('/app/jobs');
  await expect(stage(page)).toHaveText(recruiterSees ?? '');
  await expect(row(page, 'Senior Product Manager, Payments')).toHaveCount(0);
});
