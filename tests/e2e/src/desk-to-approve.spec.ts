import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, pickJobTypeAndTitle, primaryButtons, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-084 (ADR-014): My desk's scoring guides to approve, kept as action cards in Simple mode (AIV-P1-266, "Existing
// items stay on the desk"). A recruiter alone in a fresh workspace sees the draft she just saved, counted in what needs
// her today, opens it from the keyboard, approves it, and its card leaves. A hiring owner never sees the card. Drafting answers from tests/e2e/ai-fixtures.json (senior-ai-engineer). The query, roles and row-level
// security are in tests/integration jobs.test.ts.

const DESCRIPTION =
  'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
  'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
  'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
  'The assistant answers merchants in Arabic and English.';

async function saveDraft(page: Page, title: string) {
  await page.goto('/app/jobs/new');
  await pickJobTypeAndTitle(page, title);
  await page.getByLabel('Job description').fill(DESCRIPTION);
  await page.getByRole('button', { name: 'Draft competencies' }).click();
  await expect(page.getByText('Weights total 100%')).toBeVisible();
  await page.getByRole('button', { name: 'Save job and scoring guide' }).click();
  await expect(page.getByText(/^Job saved\./)).toBeFocused();
}

for (const theme of themes) {
  test(`Scenario: A solo recruiter approves a draft from My desk, from the keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    // A solo workspace of its own: Nadia's must stay empty for jobs-list.spec.ts "Empty workspace".
    const solo = `solo.desk.${theme}.${Date.now()}@example.com`;
    await approvedWorkspace(solo, `Solo ${theme} ${Date.now()}`);
    await signIn(page, { email: solo });
    await page.waitForURL(/\/app/);
    // AIV-P1-266 "the workspace has no open job": nothing needs her, and the desk leads with Add a job (AIV-P1-165).
    await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
    await expect(page.getByText(/^\w+day \d{1,2} \w+\. Nothing needs you today\.$/)).toBeVisible();
    await expect(page.getByText('No open jobs yet.')).toBeVisible();
    await expect(primaryButtons(page)).toHaveText(['Add a job']);
    await expect(page.getByRole('link', { name: 'Add a job' })).toHaveAttribute('href', '/app/jobs/new');
    await expectAccessible(page);
    const title = `Desk AI Engineer ${theme} ${Date.now()}`;
    await saveDraft(page, title);

    await page.goto('/app');
    // SAFETY: mutation check: dropped the rubrics to approve from loadDesk's action cards -> this test failed (no
    // "{title}. Assessment cannot start." card)
    await expect(page.getByText(`${title}. Assessment cannot start.`)).toBeVisible();
    // Counted in what needs her today; its job's card waits on the scoring guide, so it asks for nothing else.
    await expect(
      page.getByText(/^\w+day \d{1,2} \w+\. 1 thing needs you today\. Everything else is moving on its own\.$/),
    ).toBeVisible();
    await expectAccessible(page);

    // Tab through the page to the row's link, which shows a focus ring, then open it with Enter.
    const open = page.getByRole('link', { name: `Open the ${title} scoring guide` });
    for (let i = 0; i < 80 && !(await open.evaluate((el) => el === document.activeElement)); i++)
      await page.keyboard.press('Tab');
    await expect(open).toBeFocused();
    expect(await open.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]+\/rubric$/);
    // AIV-P1-165: approving is confirmed in the preview card, with a reason.
    await page.getByRole('button', { name: 'Approve scoring guide' }).click();
    await page.getByRole('textbox', { name: 'Reason, recorded in the audit log' }).fill('Matches the job description');
    await page.getByRole('button', { name: 'Confirm approval' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Version 1 is approved. Assessment can now start for this job.' }),
    ).toBeVisible();

    await page.goto('/app');
    await expect(page.getByText(`${title}, version 1.`)).toHaveCount(0);
  });
}

test('Scenario Outline: Only members who may approve see the section (hiring owner)', async ({ page }) => {
  await signIn(page, { email: 'hana.owner@example.com' });
  await page.waitForURL(/\/app/);
  // A hiring owner opens the desk (AIV-P1-091) but is never asked to approve a recruiter's draft.
  await page.goto('/app');
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
  await expect(page.getByText(/Assessment cannot start\./)).toHaveCount(0);
  // Nor "Add a job": only admins and recruiters add jobs.
  await expect(page.getByRole('link', { name: 'Add a job' })).toHaveCount(0);
});
