import { createDb } from '@credalent/db/client';
import { createPublicJobs } from '@credalent/jobs/composition';
import { expect, test, type Page } from '@playwright/test';
import { databaseUrl } from '../playwright.config.ts';
import { expectAccessibleInBothThemes, t } from './a11y.ts';
import { signIn, signInOperator } from './auth.ts';

// AIV-P2-094: the pilot-mode project's app runs with PILOT_MODE unset, so on, as dev and the pilot do. The candidate
// site answers 404, nothing links into it, and no price or plan shows; recruiters and operators work as before
// (pilot-journey.spec.ts runs on this app too). AP (seed.ts) plays the pilot recruiter: personas.md's Layla Haddad is
// not seeded. Server actions refusing before they read input: startCandidateSignIn.test.ts, completeSignUp.test.ts.
// Synthetic people only.

const PIA = 'pia.platform@example.com';
// A price reads "AED 49 a month"; the catalogue's own words ("a month end") are not one.
const PRICE = /\bAED\b|\d a month\b/;

let slug = '';
test.beforeAll(async () => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [job] = await createPublicJobs(db).listPublicJobs();
    if (!job) throw new Error('seed.ts published no candidate-site job');
    slug = job.slug;
  } finally {
    await db.$client.end();
  }
});

const pages = () => [
  '/candidates',
  '/candidates/jobs',
  `/candidates/jobs/${slug}`,
  `/candidates/jobs/${slug}/apply`,
  '/candidates/signup',
  '/candidates/sign-in',
  '/candidates/me',
  '/candidates/me/applications',
];

/** The standard not-found page: no candidate-site header, no Plus offer and no price. */
async function expectNotFound(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBe(404);
  await expect(page.getByRole('heading', { level: 1, name: t('access.notFoundTitle') })).toBeVisible();
  // The standard 404's title (the root layout's), not the candidate site's.
  await expect(page).toHaveTitle(t('app.title'));
  await expect(page.getByRole('navigation', { name: 'Candidate site' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\bPlus\b/);
  await expect(page.locator('body')).not.toContainText(PRICE);
}

/** No price, and no link into the closed candidate site. */
async function expectNoPriceOrCandidateLink(page: Page, path: string) {
  const response = await page.goto(path);
  expect(response?.status(), path).toBeLessThan(400);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.locator('body'), path).not.toContainText(PRICE);
  await expect(page.locator('a[href^="/candidates"]'), path).toHaveCount(0);
}

const hrefsIn = async (page: Page, nav: string) =>
  (
    await page
      .getByRole('navigation', { name: nav })
      .getByRole('link')
      .evaluateAll((links) => links.map((link) => link.getAttribute('href') ?? ''))
  ).filter((href) => href.startsWith('/'));

// SAFETY: mutation check: removed candidateSite() from (candidate)/layout.tsx -> this test failed (the 404 page rendered inside the candidate-site header)
test('Scenario Outline: Every candidate-site address answers 404, signed out', async ({ page }) => {
  for (const path of pages()) await expectNotFound(page, path);
});

test('Scenario Outline: Every candidate-site address answers 404, signed in as a recruiter', async ({ page }) => {
  await signIn(page, { email: 'ap@example.com' });
  await expect(page).toHaveURL(/\/app$/);
  for (const path of pages()) await expectNotFound(page, path);
});

// SAFETY: mutation check: removed candidateSite() from the candidate-auth route handler -> this test failed (/api/candidate-auth/signin answered 302)
test('Scenario Outline: The candidate Auth.js endpoints and the public jobs API answer 404', async ({ request }) => {
  // No candidate session or sign-in cookie is set either.
  for (const path of ['/api/candidate-auth/signin', '/api/candidate-auth/session', `/api/public/jobs/${slug}`]) {
    const response = await request.get(path, { maxRedirects: 0 });
    expect(response.status(), path).toBe(404);
    expect(response.headers()['set-cookie'], path).toBeUndefined();
  }
  const signOut = await request.post('/api/candidate-auth/signout', { maxRedirects: 0 });
  expect(signOut.status()).toBe(404);
  expect(signOut.headers()['set-cookie']).toBeUndefined();
});

test('Scenario: The not-found page is axe clean in light and dark', async ({ page }) => {
  await expectNotFound(page, '/candidates');
  await expectAccessibleInBothThemes(page);
});

test('Scenario: A recruiter signs in to My desk, and every sidebar page shows no price and no candidate-site link', async ({
  page,
}) => {
  await signIn(page, { email: 'ap@example.com' });
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
  const paths = await hrefsIn(page, 'Primary');
  expect(paths).toContain('/app/jobs');
  for (const path of paths) await expectNoPriceOrCandidateLink(page, path);
});

test('Scenario: The rubric page of a job with a public listing has no "View public listing"', async ({ page }) => {
  // seed.ts's candidate-site employer: its five jobs are listed on the (closed) candidate site.
  await signIn(page, { email: 'employer@example.com' });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer', exact: true }).click();
  await page.getByRole('link', { name: /^Scoring guide/ }).click();
  await expect(page.getByText('Published', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unpublish' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'View public listing' })).toHaveCount(0);
  await expect(page.locator('a[href^="/candidates"]')).toHaveCount(0);
});

test('Scenario: Workspace sign-up and invitations stay open', async ({ page }) => {
  await page.goto('/signup');
  await expect(page.getByRole('heading', { name: 'Mock tenant sign-in' })).toBeVisible();
  expect((await page.goto('/invite'))?.status()).toBeLessThan(400);
  expect((await page.goto('/sign-in'))?.status()).toBe(200);
});

test('Scenario: An operator lands on /ops; the Plan cells read "Coming soon" and no console page shows a price', async ({
  page,
}) => {
  await signInOperator(page, PIA);
  const paths = await hrefsIn(page, 'Operations');
  expect(paths).toContain('/ops/workspaces');
  for (const path of paths) await expectNoPriceOrCandidateLink(page, path);

  await page.goto('/ops/workspaces');
  const rows = page
    .getByRole('table', { name: 'Workspaces' })
    .getByRole('row')
    .filter({ has: page.getByRole('cell') });
  await expect(rows.first()).toBeVisible();
  // Rows keep arriving after the first paints, so assert on content, not a count taken mid-load.
  const planCells = rows.locator('td:nth-child(8)');
  await expect(planCells.first()).toHaveText('Coming soon');
  await expect(planCells.filter({ hasNotText: /^Coming soon$/ })).toHaveCount(0);
  await expectAccessibleInBothThemes(page);

  await rows.first().getByRole('link').first().click();
  await expect(page).toHaveURL(/\/ops\/workspaces\/[0-9a-f-]{36}$/);
  await expect(page.locator('dt', { hasText: /^Plan$/ }).locator('xpath=following-sibling::dd')).toHaveText(
    'Coming soon',
  );
  await expectNoPriceOrCandidateLink(page, new URL(page.url()).pathname);
});

test('Scenario: Nothing links into the closed candidate site from the website, and its keyboard path skips it', async ({
  page,
}) => {
  await expectNoPriceOrCandidateLink(page, '/');
  await expect(page.getByRole('link', { name: 'For candidates' })).toHaveCount(0);
  for (const name of [
    'Skip to content',
    'Credalent home',
    'How it works',
    'Jobs we cover',
    'Why trust it',
    'Sign in',
  ]) {
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name, exact: true }).first()).toBeFocused();
  }
});
