import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-196, a step of J3: the live interview page. In AP's workspace "Demo" (seed.ts) Daniel Novak's Round 1 on
// Senior AI Engineer is in progress with AP as its interviewer, a video round (the built-in plan, AIV-P2-095). These
// tests only read: scorecard.spec.ts owns the draft they would otherwise change.
const AP = 'ap@example.com';
const TITLE = 'Round 1 with Daniel Novak';

for (const theme of themes) {
  test(`Scenario: Start the live page from the scorecard, and come back by keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await page.goto('/app/interviews');
    await page
      .getByRole('row')
      .filter({ hasText: 'Daniel Novak' })
      .getByRole('link', { name: 'Open scorecard' })
      .click();
    await page.getByRole('link', { name: 'Start video interview' }).click();

    await expect(page).toHaveURL(/\/app\/interviews\/[0-9a-f-]+\/live$/);
    await expect(page).toHaveTitle('Live interview · Credalent');
    await expect(page.getByRole('heading', { level: 1, name: TITLE })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Interviews/ }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('region', { name: 'Video call' })).toContainText('The Teams call will open here');
    await expect(page.getByText(/^\d of 2 competencies rated$/)).toBeVisible();
    await expect(page.getByText(/^\d of 4 questions marked$/)).toBeVisible();
    // The scorecard's own competency cards, saved to the same draft.
    await expect(page.getByRole('region', { name: /^Retrieval and evaluation/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit scorecard' })).toHaveCount(0);
    await expectAccessible(page);

    // Keyboard: the one primary action goes back to the scorecard, where the interview is submitted.
    const end = page.getByRole('link', { name: 'End interview and review' });
    await end.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Round 1 scorecard: Daniel Novak' })).toBeVisible();
  });
}

// Priya Nair's Round 1 (seed.ts) is AP's too and no other spec opens its scorecard, so this test writes to its draft.
test('Scenario: A rating and note on the live page are on the scorecard after "End interview and review"', async ({
  page,
}) => {
  const NOTE = 'Explained the refusal path and how it was evaluated';
  await signIn(page, { email: AP });
  await page.goto('/app/interviews');
  await page.getByRole('row').filter({ hasText: 'Priya Nair' }).getByRole('link', { name: 'Open scorecard' }).click();
  await page.getByRole('button', { name: 'Start video interview' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Round 1 with Priya Nair' })).toBeVisible();

  const card = page.getByRole('region', { name: /^LLM systems in production/ });
  // By keyboard: focus the rating, arrow to "Clearly shown", Tab to the note.
  const ratingGroup = card.getByRole('radiogroup', { name: /^Your assessment/ });
  await ratingGroup.getByRole('radio', { name: 'Not shown' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(ratingGroup.getByRole('radio', { name: 'Clearly shown' })).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(card.getByLabel('What you saw or heard')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(NOTE);
  await expect(page.getByText('1 of 1 competency rated')).toBeVisible();

  // Ended at once, inside the autosave delay: the button saves before the scorecard reads the draft.
  await page.getByRole('button', { name: 'End interview and review' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Round 1 scorecard: Priya Nair' })).toBeVisible();
  const scorecardCard = page.getByRole('region', { name: /^LLM systems in production/ });
  await expect(scorecardCard.getByRole('radio', { name: 'Clearly shown' })).toBeChecked();
  await expect(scorecardCard.getByLabel('What you saw or heard')).toHaveValue(NOTE);
});
