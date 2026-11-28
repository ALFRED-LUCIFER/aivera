import { expect, test, type Page } from '@playwright/test';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-008 J1 step 4, Add a job step 2: Draft competencies. The model is the fake, answering from recorded fixtures
// (tests/e2e/ai-fixtures.json, the eval set's senior-ai-engineer case) by description text. Mira's "Draft Studio" and
// Karim's "Spent Budget Co" (seed.ts) are spent on by these tests only. "No candidate data reaches the prompt" and the
// citation contract's rejection of an uncited answer are unit tests (modules/jobs draft-competencies.test.ts).

const DESCRIPTION =
  'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
  'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
  'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
  'The assistant answers merchants in Arabic and English.';
const FAILING = 'You will keep our flaky assistants running.';

async function fill(page: Page, title: string, description: string, email = 'mira@example.com') {
  await signIn(page, { email });
  await page.goto('/app/jobs/new');
  await page.getByLabel('Job type').selectOption({ label: 'AI and LLM engineering' });
  await page.getByLabel('Job title').fill(title);
  await page.getByLabel('Job description').fill(description);
}
const draftButton = (page: Page) => page.getByRole('button', { name: 'Draft competencies' });
const table = (page: Page) => page.getByRole('table', { name: 'Drafted competencies' });
const rowOf = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });

for (const theme of themes) {
  test(`Scenario: Drafting the Senior AI Engineer description, cited, from the keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await page.setViewportSize({ width: 1280, height: 800 });
    await fill(page, 'Senior AI Engineer', DESCRIPTION);
    // AIV-P1-165 "Save appears only when there is a draft to save".
    const saveButton = page.getByRole('button', { name: 'Save job and scoring guide' });
    await expect(saveButton).toHaveCount(0);
    await draftButton(page).focus();
    await page.keyboard.press('Enter');

    await expect(page.getByRole('heading', { name: 'From your job description · 4 competencies' })).toBeVisible();
    await expect(page.getByText('2. Competencies, drafted and suggested')).toHaveAttribute('aria-current', 'step');
    await expect(saveButton).toBeVisible();
    // AIV-P1-165 "After drafting, the job fields collapse and the list leads": one line to expand, which takes the
    // focus, and at 1280 x 800 the stepper, the summary and the first competencies share the screen.
    const details = page.getByRole('button', { name: 'Edit job details' });
    const summary = page.getByText('Senior AI Engineer · AI and LLM engineering');
    await expect(summary).toBeFocused();
    await expect(summary).toBeInViewport({ ratio: 1 });
    await expect(details).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByLabel('Job description')).toBeHidden();
    await expect(page.getByRole('navigation', { name: 'Steps' })).toBeInViewport({ ratio: 1 });
    for (const name of ['LLM systems in production', 'Retrieval and evaluation'])
      await expect(rowOf(page, name)).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Tab');
    await expect(details).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(details).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByLabel('Job description')).toHaveValue(DESCRIPTION);
    await page.keyboard.press('Space');
    await expect(page.getByLabel('Job title')).toBeHidden();
    const rows = [
      [
        'LLM systems in production',
        'A shipped assistant or RAG system with real users, and their part in it',
        '25%',
        '4 of 5',
        'Mandatory',
        'ship and run LLM assistants and retrieval systems that real merchants use every day',
      ],
      [
        'Retrieval and evaluation',
        'Eval sets and retrieval metrics, and how they changed decisions',
        '20%',
        '4 of 5',
        'Mandatory',
        'build the eval sets and retrieval metrics that decide what we ship',
      ],
      [
        'Python service engineering',
        'Production Python they wrote: services, tests, deployment',
        '15%',
        '3 of 5',
        'Mandatory',
        'write production Python services, with tests, and deploy them yourself',
      ],
      [
        'Cost and reliability',
        'Numbers on latency, cost per request and incidents handled',
        '15%',
        '2 of 5',
        'Desirable',
        'You keep latency, cost per request and incidents in check',
      ],
    ] as const;
    for (const [name, evidence, weight, level, type, quote] of rows) {
      const row = rowOf(page, name);
      await expect(row.getByRole('cell').nth(0)).toContainText(evidence);
      await expect(row.getByRole('cell').nth(1)).toHaveText(weight);
      await expect(row.getByRole('cell').nth(2)).toHaveText(level);
      await expect(row.getByRole('cell').nth(3)).toHaveText(type);
      // Scenario: Every drafted competency cites the description: its sentence, the quote in the shared highlight.
      await expect(row.getByText('From your description:')).toBeVisible();
      await expect(row.locator('mark')).toHaveText(`cited from your description ${quote}`);
    }
    await expect(
      page.getByRole('term').filter({ hasText: 'Evidence that counts for this job type' }).locator('+ dd'),
    ).toHaveText('Eval harnesses, prompt libraries, shipped assistants');
    await expectAccessible(page);

    // Keep, edit and remove, by keyboard. Nothing is applied beyond this page.
    await rowOf(page, 'Cost and reliability').getByRole('button', { name: 'Edit Cost and reliability' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Competency name, Cost and reliability')).toBeFocused();
    await page.getByLabel('Level the job needs, Cost and reliability').selectOption({ label: '3 of 5' });
    await page.getByLabel('Type, Cost and reliability').selectOption({ label: 'Mandatory' });
    await expectAccessible(page);
    // In edit mode the row holds inputs, not text: its one Done button.
    await table(page).getByRole('button', { name: 'Done' }).click();
    await expect(rowOf(page, 'Cost and reliability').getByRole('cell').nth(2)).toHaveText('3 of 5');
    await expect(rowOf(page, 'Cost and reliability').getByRole('cell').nth(3)).toHaveText('Mandatory');

    await rowOf(page, 'Python service engineering')
      .getByRole('button', { name: 'Remove Python service engineering' })
      .focus();
    await page.keyboard.press('Enter');
    // Removed from the scoring guide, kept on the page to restore (AIV-P1-009); the heading counts the three kept.
    await expect(rowOf(page, 'Python service engineering')).toContainText(
      'Python service engineering removed from this scoring guide.',
    );
    await expect(page.getByRole('button', { name: 'Restore Python service engineering' })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'From your job description · 3 competencies' })).toBeVisible();

    // AIV-P1-165 "Remove is a real button": reached by Tab from Edit, and Space removes as Enter does.
    await rowOf(page, 'LLM systems in production')
      .getByRole('button', { name: 'Edit LLM systems in production' })
      .focus();
    await page.keyboard.press('Tab');
    const remove = page.getByRole('button', { name: 'Remove LLM systems in production' });
    await expect(remove).toBeFocused();
    expect(await remove.evaluate((element) => element.tagName)).toBe('BUTTON');
    await page.keyboard.press('Space');
    await expect(rowOf(page, 'LLM systems in production')).toContainText(
      'LLM systems in production removed from this scoring guide.',
    );
    await expect(page.getByRole('heading', { name: 'From your job description · 2 competencies' })).toBeVisible();
  });
}

// AIV-P1-145: the cap is 12. The eval set's qa-automation-long case states ten needs; at a cap of 8 the last were lost.
const LONG = [
  'You will own test automation for the checkout and payments web app used by merchants every day.',
  'What you will do:',
  '- Design and maintain end-to-end tests in Playwright for the checkout flows.',
  '- Write API tests for the payments and refunds services.',
  '- Run the tests in our CI pipeline and keep them fast and stable.',
  '- Find and fix flaky tests, and report what caused them.',
  '- Plan test coverage with product managers and engineers before work starts.',
  '- Test accessibility with screen readers and automated checks.',
  '- Run load tests before every sales event and report the results.',
  '- Review pull requests for testability.',
  '- Write clear bug reports that engineers can reproduce.',
  '- Mentor two junior testers.',
].join('\n');
async function draftLong(page: Page, title: string) {
  await fill(page, title, LONG);
  await page.getByLabel('Job type').selectOption({ label: 'QA and test automation' });
  await draftButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'From your job description · 10 competencies' })).toBeVisible();
}

for (const theme of themes) {
  test(`Scenario: A long description's stated needs all appear in Add a job, from the keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await draftLong(page, 'Senior QA Automation Engineer, Checkout');
    // Ten rows under the header row, each quoting one line of the description.
    const rows = table(page).getByRole('row').filter({ hasText: 'From your description:' });
    await expect(rows).toHaveCount(10);
    for (const row of await rows.all()) {
      const quote = (await row.locator('mark').innerText()).replace('cited from your description', '').trim();
      expect(LONG.split('\n').some((line) => line.includes(quote))).toBe(true);
    }
    // The last stated need, which a cap of 8 dropped.
    await expect(rowOf(page, 'Mentoring Junior Testers').locator('mark')).toContainText('Mentor two junior testers.');
    await expect(page.getByText('Weights total 100%')).toBeVisible();
    await expectAccessible(page);

    await rowOf(page, 'Mentoring Junior Testers')
      .getByRole('button', { name: 'Edit Mentoring Junior Testers' })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Competency name, Mentoring Junior Testers')).toBeFocused();
    await table(page).getByRole('button', { name: 'Done' }).click();
    await rowOf(page, 'Mentoring Junior Testers')
      .getByRole('button', { name: 'Remove Mentoring Junior Testers' })
      .focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'From your job description · 9 competencies' })).toBeVisible();
  });
}

test('Scenario: The longer draft stays a draft the recruiter decides on', async ({ page, context }) => {
  const title = `Long QA Engineer ${Date.now()}`;
  await draftLong(page, title);
  await expect(
    page.getByText(
      'Competencies are the skills and knowledge the job needs. The drafted ones are suggestions: keep, edit or remove each. Nothing is saved until you choose Save job and scoring guide.',
    ),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Remove Bug Reporting' }).click();
  // Nothing was saved by drafting or removing: another tab's Jobs list has no such job.
  const jobs = await context.newPage();
  await jobs.goto('/app/jobs');
  await expect(jobs.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
  await expect(jobs.getByText(title)).toHaveCount(0);

  await page.getByRole('button', { name: 'Save job and scoring guide' }).click();
  await expect(page.getByText(/Job saved\. These competencies are now version 1/)).toBeVisible();

  // Version 1, a draft, with exactly the rows she kept (nine drafted, two suggested) and weights totalling 100.
  await jobs.reload();
  await expect(jobs.getByRole('row').filter({ has: jobs.getByRole('link', { name: title }) })).toContainText(
    'Draft, needs approval',
  );
  await jobs.getByRole('link', { name: title }).click();
  await expect(jobs.getByRole('heading', { name: 'Version 1 is ready for you to approve' })).toBeVisible();
  const rows = jobs.getByRole('row').filter({ hasText: /\d+%/ });
  await expect(rows).toHaveCount(11);
  const weights = (await rows.allInnerTexts()).map((text) => Number(/(\d+)%/.exec(text)?.[1]));
  expect(weights.reduce((sum, weight) => sum + weight, 0)).toBe(100);
  await expect(rows.filter({ hasText: 'Mentoring Junior Testers' })).toHaveCount(1);
  await expect(jobs.getByText('Bug Reporting')).toHaveCount(0);
});

test('Scenario: Before drafting', async ({ page }) => {
  await fill(page, 'Senior AI Engineer', DESCRIPTION);
  await expect(
    page.getByText(
      'Choose Draft competencies. Competencies are the skills and knowledge the job needs. Credalent reads the description for a Senior AI Engineer, drafts the competencies it ' +
        'states, and suggests the ones it leaves out, such as knowledge of your industry or market.',
    ),
  ).toBeVisible();
  await expect(table(page)).toHaveCount(0);
});

// Once, not per theme: each run is three failed attempts, and five in a row open the client's circuit breaker for every
// other test on this server. Dark mode's alert is checked by the budget test.
test('Scenario: Drafting in progress, then the AI service fails', async ({ page }) => {
  await fill(page, 'Flaky AI Engineer', FAILING);
  await draftButton(page).click();
  // The fake fails every attempt, and the client retries with back-off: well over a second.
  const busy = page.getByRole('button', { name: 'Drafting competencies…' });
  await expect(busy).toBeDisabled();
  await expect(page.getByRole('alert').filter({ hasText: 'Credalent could not draft' })).toHaveText(
    'Credalent could not draft competencies. You can try again or add them yourself.',
    { timeout: 20_000 },
  );
  await expect(draftButton(page)).toBeEnabled();
  await expectAccessible(page);

  // The recruiter writes competencies by hand, or starts from the job type's starters.
  await page.getByRole('button', { name: 'Add competency' }).click();
  await expect(page.getByLabel('Competency name, New competency')).toBeFocused();
  await page.keyboard.type('Assistant operations');
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(rowOf(page, 'Assistant operations')).toBeVisible();
  await page.getByRole('button', { name: 'Remove Assistant operations' }).click();
  // A job is saved with its scoring guide: saving with no competency kept asks for one and stores nothing.
  await page.getByRole('button', { name: 'Save job and scoring guide' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Keep at least' })).toHaveText(
    'Keep at least one competency to save the job and scoring guide.',
  );
  await expect(page).toHaveURL(/\/app\/jobs\/new$/);
  await page.getByRole('button', { name: 'Use the starter competencies' }).click();
  await expect(rowOf(page, 'Retrieval and evaluation').getByRole('cell').nth(1)).toHaveText('25%');
});

for (const theme of themes) {
  test(`The daily AI budget is used: a clear state, and competencies by hand (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await fill(page, 'Senior AI Engineer', DESCRIPTION, 'karim@example.com');
    await draftButton(page).click();
    await expect(page.getByRole('alert').filter({ hasText: 'AI allowance' })).toHaveText(
      "This workspace has used today's AI allowance. You can add competencies yourself, or draft them tomorrow.",
    );
    await expect(page.getByRole('button', { name: 'Add competency' })).toBeVisible();
    await expectAccessible(page);
  });
}

test('Scenario: Nothing is saved by drafting', async ({ page }) => {
  await fill(page, 'Unsaved Draft Engineer', DESCRIPTION);
  // Enter in a field drafts (Draft is the form's default button); it never saves the job.
  await page.getByLabel('Job title').press('Enter');
  await expect(page).toHaveURL(/\/app\/jobs\/new$/);
  await expect(page.getByRole('heading', { name: 'From your job description · 4 competencies' })).toBeVisible();
  await page.goto('/app/jobs');
  await expect(page.getByRole('heading', { level: 1, name: 'Jobs' })).toBeVisible();
  await expect(page.getByText('Unsaved Draft Engineer')).toHaveCount(0);
});
