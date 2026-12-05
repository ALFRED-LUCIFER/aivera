import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db/client';
import { createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { expect, test } from '@playwright/test';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// The job header's own actions: close and reopen (AIV-P1-206), edit the job's details (AIV-P1-207). Each test gets a fresh
// workspace of its own with one job at "Round 1 interviews", so the seed's jobs stay as they are. The audit entries, the
// unpublish, the unchanged scoring guide and the roles are proven against PostgreSQL in tests/integration/src/jobs.test.ts.

async function jobAtRound1(tag: string) {
  const email = `close.${tag}.${Date.now()}@example.com`;
  const { workspaceId, creatorUserId } = await approvedWorkspace(email, `Close ${tag} ${Date.now()}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const jobId = await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic demo job.',
        location: 'DIFC, Dubai',
        synthetic: true,
      });
      const version = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable LLM features.',
        competencies: [
          {
            name: 'LLM systems in production',
            evidenceExpected: 'A shipped system with real users',
            weightPercent: 100,
            levelNeeded: 4,
            type: 'mandatory',
            origin: 'from_description',
          },
        ],
      });
      await jobs.approveRubric(ctx, version.id);
      await jobs.changeStage(ctx, job.id, 'round_1');
      return job.id;
    });
    return { email, jobId };
  } finally {
    await db.$client.end();
  }
}

test('Scenario: Close a job with a reason, find it under Closed, and reopen it', async ({ page }) => {
  const { email, jobId } = await jobAtRound1('flow');
  await signIn(page, { email });
  await page.goto(`/app/jobs/${jobId}/candidates`);
  await expect(page.getByRole('heading', { level: 1, name: 'Senior AI Engineer' })).toBeVisible();

  await page.getByRole('button', { name: 'Close job' }).click();
  const dialog = page.getByRole('dialog', { name: 'Close this job' });
  await expect(dialog.getByText('No candidate is moved or contacted', { exact: false })).toBeVisible();
  // AIV-P1-290: the reason starts from an editable default naming the action.
  const reason = dialog.getByLabel('Why is the job closing?', { exact: false });
  await expect(reason).toHaveValue('Closed Senior AI Engineer');
  // Scenario: A reason is required.
  await reason.fill('');
  await dialog.getByRole('button', { name: 'Close job' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Say why the job is closing.');
  // Opened again with the reason cleared, the default is back; the job closes with it.
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Close job' }).click();
  await expect(reason).toHaveValue('Closed Senior AI Engineer');
  await dialog.getByRole('button', { name: 'Close job' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText('Closed', { exact: true })).toBeVisible();
  // The closed job's pages stay readable.
  await expect(page.getByRole('navigation', { name: 'Stages of this job' })).toBeVisible();

  await page.goto('/app/jobs');
  await expect(page.getByRole('radio', { name: 'All 0' })).toBeChecked();
  await expect(page.getByRole('link', { name: 'Senior AI Engineer' })).toHaveCount(0);
  // The tabs are a native radio group: from "All", the left arrow wraps to the last tab, "Closed".
  await page.getByRole('radio', { name: 'All 0' }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('radio', { name: 'Closed 1' })).toBeChecked();
  await expect(page).toHaveURL(/\?filter=closed$/);
  const row = page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Senior AI Engineer' }) });
  await expect(row).toContainText('Closed');

  await row.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await page.getByRole('button', { name: 'Reopen job' }).click();
  const reopen = page.getByRole('dialog', { name: 'Reopen this job' });
  await expect(reopen.getByLabel('Why is the job reopening?', { exact: false })).toHaveValue(
    'Reopened Senior AI Engineer',
  );
  await reopen.getByLabel('Why is the job reopening?', { exact: false }).fill('Offer declined');
  await reopen.getByRole('button', { name: 'Reopen job' }).click();
  await expect(reopen).toBeHidden();
  await expect(page.getByText('Closed', { exact: true })).toHaveCount(0);

  await page.goto('/app/jobs');
  await expect(
    page.getByRole('row').filter({ has: page.getByRole('link', { name: 'Senior AI Engineer' }) }),
  ).toContainText('Round 1 interviews');
  await expect(page.getByRole('radio', { name: 'Closed 0' })).toBeVisible();
});

for (const theme of themes) {
  test(`axe passes on the close dialog, by keyboard, and Escape closes it (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    const { email, jobId } = await jobAtRound1(theme);
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email });
    await page.goto(`/app/jobs/${jobId}/candidates`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // "Edit job details", then "Close job", follow "Add CVs" in the header's actions.
    await page.getByRole('button', { name: 'Add CVs' }).focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Close job' })).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Close this job' });
    await expect(dialog).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Close job' })).toBeFocused();
    await expect(page.getByText('Closed', { exact: true })).toHaveCount(0);
  });
}

test('Scenario: Editing the title and location from the job header shows on Jobs; the title is required', async ({
  page,
}) => {
  const { email, jobId } = await jobAtRound1('edit');
  await signIn(page, { email });
  await page.goto(`/app/jobs/${jobId}/description`);
  await page.getByRole('button', { name: 'Edit job details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit job details' });
  await expect(dialog.getByText('Your scoring guide does not change.', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('link', { name: 'edit the scoring guide.' })).toHaveAttribute(
    'href',
    `/app/jobs/${jobId}/rubric`,
  );
  const title = dialog.getByRole('textbox', { name: 'Job title' });
  await expect(title).toHaveValue('Senior AI Engineer');
  // Scenario: The title is required.
  await title.fill('');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Enter the job title.');
  await title.fill('Senior AI Engineer, Applied ML');
  await dialog.getByRole('textbox', { name: 'Location (optional)' }).fill('Dubai, hybrid');
  await dialog.getByRole('button', { name: 'Save details' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Senior AI Engineer, Applied ML' })).toBeVisible();
  await expect(page.getByText(/Dubai, hybrid/)).toBeVisible();

  // The scoring-guide link closes the form as it opens the rubric page.
  await page.getByRole('button', { name: 'Edit job details' }).click();
  await dialog.getByRole('link', { name: 'edit the scoring guide.' }).click();
  await expect(page).toHaveURL(`/app/jobs/${jobId}/rubric`);
  await expect(dialog).toBeHidden();

  await page.goto('/app/jobs');
  await expect(page.getByRole('link', { name: 'Senior AI Engineer, Applied ML' })).toBeVisible();
});

for (const theme of themes) {
  test(`axe passes on the edit details form, by keyboard, and Escape closes it (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    const { email, jobId } = await jobAtRound1(`edit-${theme}`);
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email });
    await page.goto(`/app/jobs/${jobId}/candidates`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: 'Add CVs' }).focus();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Edit job details' })).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Edit job details' });
    await expect(dialog).toBeVisible();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Edit job details' })).toBeFocused();
  });
}
