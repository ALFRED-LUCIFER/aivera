import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, primaryButtons, themes } from './gallery.ts';

// AIV-P3-008, journey J5 step 6: the apply form at /candidates/jobs/[slug]/apply, for the five synthetic jobs published
// by seed.ts ("Candidate site employers"). This harness has no Blob storage (AZURE_STORAGE_BLOB_URL unset), so no CV is
// stored here: the upload, the application, consent, link and outbox event in one transaction are proven against
// Azurite and PostgreSQL in tests/integration/src/apply.test.ts, and the scan message in ApplyForm.test.tsx. This spec
// covers the page, the guest path into the recruiter's Inbox, the keyboard path and axe. Synthetic people only; each
// signed-in candidate uses a new address, so a retry or a reused database never starts from "already applied".

const EMPLOYER = 'employer@example.com';
const stamp = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

const openApply = async (page: Page, title: string) => {
  await page.goto('/candidates/jobs');
  await page.getByRole('link', { name: `View job: ${title}` }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await page.getByRole('link', { name: 'Apply' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `Apply for ${title}` })).toBeVisible();
};

const fill = async (page: Page, name: string, email: string) => {
  await page.getByLabel('Full name').fill(name);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Where you are based').fill('Dubai, UAE');
};
const consent = (page: Page) =>
  page.getByRole('checkbox', {
    name: 'I agree that the hiring team for this job may review what I share. I can ask for it to be deleted.',
  });
const send = (page: Page) => page.getByRole('button', { name: 'Send application' });

for (const [job, first, second] of [
  ['Senior AI Engineer', 'LLM systems in production', 'Retrieval and evaluation'],
  ['QA Automation Engineer', 'Test automation design', 'Defect finding and reporting'],
  ['Real Estate Sales Consultant', 'Closing sales', 'Prospecting and pipeline'],
  ['Senior Software Engineer, Banking', 'System design in production', 'Code quality and testing'],
] as const)
  test(`Scenario Outline: ${job}: the work section asks for "${first}" and "${second}", and shows no weight`, async ({
    page,
  }) => {
    await openApply(page, job);
    const work = page.getByRole('region', { name: '3. Your work' });
    await expect(work.getByLabel(first)).toBeVisible();
    await expect(work.getByLabel(second)).toBeVisible();
    await expect(work.getByRole('textbox')).toHaveCount(2);
    await expect(page.getByRole('main')).not.toContainText(/weight|%|score/i);
  });

test('the form follows the artboard: three numbered sections, the Plus teasers with no price, one primary button', async ({
  page,
}) => {
  await openApply(page, 'Senior AI Engineer');
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['1. About you', '2. Your CV', '3. Your work']);
  await expect(page.getByText('PDF or Word, up to 10 MB.')).toBeVisible();
  await expect(page.getByText('Use a CV Credalent tailors for this job.')).toBeVisible();
  await expect(page.getByText('Attach evidence from your portfolio in one click.')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/AED|a month|\/mo/i);
  await expect(primaryButtons(page)).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Create a free account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Cancel' })).toHaveAttribute(
    'href',
    /^\/candidates\/jobs\/senior-ai-engineer-/,
  );
});

test('Scenario: Sending an application as a guest, by keyboard: it arrives in the recruiter Inbox as "Careers page"', async ({
  page,
  browser,
}) => {
  const name = `Layla Haddad ${stamp()}`;
  await openApply(page, 'Senior AI Engineer');
  // The keyboard path: every field in order, the box ticked with Space, the application sent with Enter.
  await page.getByLabel('Full name').focus();
  await page.keyboard.type(name);
  await page.keyboard.press('Tab');
  await page.keyboard.type(`layla.${stamp()}@example.com`);
  await page.keyboard.press('Tab');
  await page.keyboard.type('Dubai, UAE');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Upload CV' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.type('https://github.com/example/llm-eval-harness');
  await page.keyboard.press('Tab');
  await page.keyboard.type('https://work.credalent.example/evals');
  await page.keyboard.press('Tab');
  await expect(consent(page)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(consent(page)).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(send(page)).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByText('Application sent for Senior AI Engineer.')).toBeVisible();
  await expect(
    page.getByText(
      'A recruiter will review your work against the six competencies. You can follow each stage, and answer any evidence request, from My applications.',
    ),
  ).toBeVisible();
  await expect(page.getByText(/no links to your work/)).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Go to My applications' })).toHaveAttribute('href', '/candidates/me');

  // The recruiter's Inbox shows it, with its source.
  const recruiter = await (await browser.newContext()).newPage();
  await signIn(recruiter, { email: EMPLOYER });
  await recruiter.goto('/app/inbox');
  const row = recruiter.getByRole('row').filter({ has: recruiter.getByText(name, { exact: true }) });
  await expect(row).toContainText('Careers page');
  await recruiter.context().close();
});

test('Scenario: Consent is required: nothing is sent and the box has its message', async ({ page }) => {
  await openApply(page, 'Senior AI Engineer');
  await fill(page, 'Omar Rahman', `omar.${stamp()}@example.com`);
  await send(page).click();
  await expect(page.getByText('Tick the box to agree before you send.')).toBeVisible();
  await expect(consent(page)).toHaveAttribute('aria-invalid', 'true');
  await expect(consent(page)).toHaveAccessibleDescription('Tick the box to agree before you send.');
  await expect(page.getByText('Application sent for')).toHaveCount(0);
  await consent(page).check();
  await send(page).click();
  await expect(page.getByText('Application sent for Senior AI Engineer.')).toBeVisible();
});

test('a name and a well-formed email are asked for, each with its own message', async ({ page }) => {
  await openApply(page, 'Senior AI Engineer');
  await consent(page).check();
  await page.getByLabel('Email').fill('not-an-email');
  await send(page).click();
  await expect(page.getByText('Enter your full name.')).toBeVisible();
  await expect(page.getByText('Enter an email address, like you@mail.example.')).toBeVisible();
  await expect(page.getByLabel('Full name')).toHaveAttribute('aria-invalid', 'true');
});

test('Scenario: Evidence is optional: sending with no work links says evidence can be added later', async ({
  page,
}) => {
  await openApply(page, 'QA Automation Engineer');
  await fill(page, 'Yusuf Karim', `yusuf.${stamp()}@example.com`);
  await consent(page).check();
  await send(page).click();
  await expect(page.getByText('Application sent for QA Automation Engineer.')).toBeVisible();
  await expect(
    page.getByText('You sent no links to your work. You can add evidence later, and the recruiter may ask for it.'),
  ).toBeVisible();
});

test('Scenario: A link that is not a web address is refused before anything is sent', async ({ page }) => {
  await openApply(page, 'Senior AI Engineer');
  await fill(page, 'Omar Rahman', `omar.${stamp()}@example.com`);
  await page.getByLabel('LLM systems in production').fill('javascript:alert(1)');
  await consent(page).check();
  await send(page).click();
  await expect(page.getByText('Enter a web link, like https://example.com.')).toBeVisible();
  await expect(page.getByText('Application sent for')).toHaveCount(0);
});

test('a guest who sends again with the same email is told nothing: a second, unmatched application, never "already applied"', async ({
  page,
}) => {
  const email = `nour.${stamp()}@example.com`;
  for (let attempt = 0; attempt < 2; attempt++) {
    await openApply(page, 'Real Estate Sales Consultant');
    await fill(page, 'Nour Saleh', email);
    await consent(page).check();
    await send(page).click();
    await expect(page.getByText('Application sent for Real Estate Sales Consultant.')).toBeVisible();
  }
});

for (const [file, payload] of [
  ['a 12 MB PDF', { name: 'cv-sample.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(12 * 1024 * 1024) }],
  ['a .exe file', { name: 'cv-sample.exe', mimeType: 'application/x-msdownload', buffer: Buffer.alloc(2048) }],
] as const)
  test(`Scenario Outline: CV upload limits: ${file} shows "PDF or Word, up to 10 MB."`, async ({ page }) => {
    await openApply(page, 'Senior AI Engineer');
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: 'Upload CV' }).click();
    // The picker's `accept` only filters the browser's dialog; a file chosen anyway is still refused.
    await (await chooser).setFiles({ ...payload, buffer: Buffer.from(payload.buffer) });
    // The hint beside the button, and the refusal under it: both say the limits.
    await expect(page.getByRole('main').getByText('PDF or Word, up to 10 MB.')).toHaveCount(2);
  });

// A new candidate address each run, so a retry or a reused database never starts from "already applied".
test('Scenario: A signed-in candidate has the fields filled in and is not offered an account', async ({ page }) => {
  await page.goto('/candidates/sign-in');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Mock tenant sign-in' })).toBeVisible();
  const email = `sara.${stamp()}@example.com`;
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  // A new address has no profile yet, so sign-in lands on sign-up's profile step; either way the session is the candidate's.
  await expect(page).toHaveURL(/\/candidates\/(?:me|signup)$/);
  await openApply(page, 'Senior AI Engineer');
  await expect(page.getByLabel('Full name')).not.toHaveValue('');
  await expect(page.getByLabel('Email')).toHaveValue(email);
  await expect(page.getByRole('link', { name: 'Create a free account' })).toHaveCount(0);
  // The verified email is read-only: the account links to the record that email finds, so it cannot be another's.
  await expect(page.getByLabel('Email')).toHaveAttribute('readonly', '');
  await consent(page).check();
  await send(page).click();
  await expect(page.getByText('Application sent for Senior AI Engineer.')).toBeVisible();
  // Scenario: Applying twice to the same job: the verified candidate is told, and no second application is created.
  await openApply(page, 'Senior AI Engineer');
  await consent(page).check();
  await send(page).click();
  await expect(
    page.getByRole('alert').filter({
      hasText: 'You have already applied. Add work to your application from My applications.',
    }),
  ).toBeVisible();
  await expect(page.getByLabel('Full name')).not.toHaveValue('');
});

test('a job that is no longer open, or a slug no job had, answers 404', async ({ page }) => {
  const response = await page.goto('/candidates/jobs/no-longer-open-000000000000/apply');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: 'This job is no longer open' })).toBeVisible();
});

for (const theme of themes)
  test(`axe passes on the form and on the sent state (${theme})`, async ({ page, context }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: 'http://localhost:3200' }]);
    await openApply(page, 'Senior AI Engineer');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    // The refused state: every message on screen.
    await send(page).click();
    await expect(page.getByText('Tick the box to agree before you send.')).toBeVisible();
    await expectAccessible(page);
    await fill(page, 'Layla Haddad', `layla.${stamp()}@example.com`);
    await consent(page).check();
    await send(page).click();
    await expect(page.getByText('Application sent for Senior AI Engineer.')).toBeVisible();
    await expectAccessible(page);
  });
