import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-012: AP's workspace "Demo" (seed.ts): Senior AI Engineer has version 2 approved by the Head of Engineering on
// 12 Nov 2026, superseding version 1. The Head of Engineering is its granted hiring owner.
const AP = 'ap@example.com';

/** Opens the Senior AI Engineer rubric from the Jobs list and returns its URL. */
async function openRubric(page: Page) {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await page.getByRole('link', { name: /^Job and scoring guide/ }).click();
  await expect(page).toHaveURL(/\/rubric$/);
  return page.url();
}

const table = (page: Page) => page.getByRole('table', { name: 'Agreed competencies' });

test('Scenario: Approved rubric version 2', async ({ page }) => {
  await signIn(page, { email: AP });
  await openRubric(page);
  const rows = table(page).getByRole('row');
  // The header row, then the six competencies.
  await expect(rows).toHaveCount(7);
  await expect(
    table(page)
      .getByRole('cell')
      .filter({ hasText: /^\d+%$/ }),
  ).toHaveText(['25%', '20%', '15%', '15%', '10%', '15%']);
  await expect(page.getByText('Weights total 100%')).toBeVisible();
  for (const name of ['Arabic and bilingual NLP', 'Product judgement'])
    await expect(rows.filter({ hasText: name })).toContainText('Suggested by Credalent, accepted');
  await expect(rows.filter({ hasText: 'LLM systems in production' })).not.toContainText('Suggested by Credalent');
  // AIV-P1-165: each level carries its one-line meaning.
  await expect(rows.filter({ hasText: 'Cost and reliability' })).toContainText(
    'Level 2 of 5Does routine tasks alone.Desirable',
  );
});

test('Scenario: Scoring definitions say claims count zero', async ({ page }) => {
  await signIn(page, { email: AP });
  await openRubric(page);
  // AIV-P1-165: the definitions are collapsed under their toggle.
  await expect(page.getByRole('definition').last()).toBeHidden();
  await page.getByText('Show scoring definitions').click();
  await expect(page.getByRole('definition').last()).toHaveText('Stated, with nothing to inspect. Counts as zero.');
  await expect(page.getByRole('term').last()).toHaveText('Claim only');
});

test('Scenario: Approval history and what success means', async ({ page }) => {
  await signIn(page, { email: AP });
  await openRubric(page);
  const history = page.getByRole('listitem').filter({ hasText: /^Version \d/ });
  await expect(history).toHaveText([
    'Version 2, approved · Head of Engineering · 12 Nov 2026',
    'Version 1, replaced by a newer version · Product judgement raised from 10% to 15%; Arabic NLP changed to desirable.',
  ]);
  await expect(page.getByText('Editing a weight creates a new version that needs approval again.')).toBeVisible();
  await expect(
    page.getByText(
      'Within six months, a bilingual assistant that answers merchant questions in English and Arabic is live, ' +
        'measured against an evaluation set, and running within an agreed cost per request.',
    ),
  ).toBeVisible();
});

test('Scenario: Hiring owner can read; an interviewer not on this job gets 403', async ({ page, context }) => {
  await signIn(page, { email: AP });
  const url = await openRubric(page);
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'head.engineering@example.com', name: 'Head of Engineering' });
  await page.goto(url);
  await expect(page.getByText('Weights total 100%')).toBeVisible();
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'rami@example.com' });
  expect((await page.goto(url))?.status()).toBe(403);
});

// AIV-P1-190: the demo QA Automation Engineer rubric (seed.ts) keeps "Test automation design", the starter that has
// code anchors in catalogue version 2 (migration 0029), and "Communication", which has none.
test('Scenario: The rubric shows the anchors; a competency without anchors shows nothing new', async ({ page }) => {
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'QA Automation Engineer' }).click();
  await page.getByRole('link', { name: /^Job and scoring guide/ }).click();
  const rows = table(page).getByRole('row');
  const summary = page.getByText('What each level looks like in code');
  await expect(summary).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Communication' })).not.toContainText('What each level looks like in code');
  const anchored = rows.filter({ hasText: 'Test automation design' });
  const level1 = anchored.getByRole('definition').first();
  await expect(level1).toBeHidden();
  // Opens with Enter and closes with Space, from the keyboard, with a visible focus ring.
  // Reached by Tab, so the ring (:focus-visible) shows: a scripted focus after a click shows none.
  await summary.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(summary).toBeFocused();
  expect(await summary.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(level1).toHaveText(
    "Tests only check that a page loads or a call returns; fixed sleeps instead of waits on a condition; tests depend on each other's order or shared state.",
  );
  await expect(anchored.getByRole('term')).toHaveText(['Level 1', 'Level 3', 'Level 5']);
  await expect(anchored.getByRole('definition').nth(1)).toContainText('Assertions on behaviour');
  await expect(anchored.getByRole('definition').nth(2)).toContainText('Edge and failure cases covered');
  for (const theme of themes) {
    await page.context().addCookies([{ name: 'theme', value: theme, url: page.url() }]);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByText('What each level looks like in code').focus();
    await page.keyboard.press('Enter');
    await expect(level1).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press('Space');
    await expect(level1).toBeHidden();
  }
});

for (const theme of themes) {
  test(`axe passes on the scoring guide (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openRubric(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByText('Weights total 100%')).toBeVisible();
    await expectAccessible(page);
  });
}
