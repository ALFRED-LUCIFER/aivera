import type { Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-126, a step of J2: a recruiter marks AI output on the candidate evidence profile helpful, not helpful, or
// corrected with a reason code, and nothing about the candidate changes. AP's workspace "Demo" (seed.ts): Sara Al
// Qahtani on Senior AI Engineer, with the questions ai-fixtures.json suggests for her gaps (suggested-questions.spec.ts).
const AP = 'ap@example.com';
const FIT =
  '68 of 100 backed by evidence · up to 84 if their two open claims hold · at the needed level on 4 of 6 competencies · rank 1 of 8';
const THANKS = 'Thanks. This is recorded for this workspace and changes no score.';

async function openSara(page: Page) {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await page.getByRole('table', { name: 'Ranked candidates' }).getByRole('link', { name: 'Sara Al Qahtani' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
  const questions = page.getByRole('region', { name: 'Ask in the interview' });
  const suggest = questions.getByRole('button', { name: 'Suggest interview questions' });
  // Another spec, or an earlier run on a local database, may already have stored her questions.
  if (await suggest.isVisible()) await suggest.click();
  await expect(questions.getByRole('group', { name: 'Feedback on this question' }).first()).toBeVisible();
}

const question = (page: Page) =>
  page
    .getByRole('region', { name: 'Product judgement' })
    .getByRole('group', { name: 'Feedback on this question' })
    .first();

test('Scenario: Mark a suggested question as not helpful, by keyboard', async ({ page }) => {
  await signIn(page, { email: AP });
  await openSara(page);
  const feedback = question(page);
  await feedback.getByRole('button', { name: 'Not helpful' }).focus();
  await page.keyboard.press('Enter');
  // The reason list takes focus as it opens.
  const reason = feedback.getByLabel('Reason');
  await expect(reason).toBeFocused();
  await reason.selectOption({ label: 'Not relevant to the job' });
  await page.keyboard.press('Tab');
  await expect(feedback.getByRole('button', { name: 'Record' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(feedback.getByRole('status')).toHaveText(THANKS);
  await expect(feedback.getByLabel('Reason')).toHaveCount(0);
});

test('Scenario: Correct the explanation and mark the rank line, and nothing else changes', async ({ page }) => {
  await signIn(page, { email: AP });
  await openSara(page);
  const why = page.getByRole('group', { name: 'Feedback on this explanation' });
  await why.getByRole('button', { name: 'Correct…' }).click();
  await why.getByLabel('Reason').selectOption({ label: 'Claim treated as evidence' });
  await why.getByRole('button', { name: 'Record' }).click();
  await expect(why.getByRole('status')).toHaveText(THANKS);

  const rank = page.getByRole('group', { name: 'Feedback on the rank line' });
  await rank.getByRole('button', { name: 'Helpful', exact: true }).click();
  await expect(rank.getByRole('status')).toHaveText(THANKS);
  // Changing my mind: one more verdict on the same line, with its reason.
  await rank.getByRole('button', { name: 'Not helpful' }).click();
  await rank.getByLabel('Reason').selectOption({ label: 'Evidence undervalued' });
  await rank.getByRole('button', { name: 'Record' }).click();
  await expect(rank.getByRole('status')).toHaveText(THANKS);

  // Her score, range and rank are as they were, after a reload too (AGENTS.md 1.5).
  await expect(page.getByText(FIT, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(FIT, { exact: true })).toBeVisible();
});

for (const theme of themes) {
  test(`the feedback controls with a reason list open pass axe (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openSara(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await question(page).getByRole('button', { name: 'Correct…' }).click();
    await expect(question(page).getByLabel('Reason')).toBeVisible();
    await expectAccessible(page);
  });
}
