import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createIntake, findApplication } from '@credalent/intake/composition';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P2-096, journey J3: a recruiter plans a job's interview rounds and plans the next round of a held interview. A
// workspace of its own, one job per theme with an approved rubric and one candidate whose Round 1 is completed, so the
// seeded "Demo" interviews other specs read are never changed here.
let creator: string;
/** An admin in a workspace of their own, whose default rounds the job tests above never read. */
let defaults: string;
const jobOf = new Map<string, string>();

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `alex+rounds-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Rounds ${stamp}`);
  defaults = `alex+round-defaults-${stamp}@example.com`;
  await approvedWorkspace(defaults, `Round defaults ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      for (const [i, theme] of themes.entries()) {
        const job = await jobs.createJob(ctx, {
          title: `Platform Engineer ${theme}`,
          jobType: 'ai_llm_engineering',
          description: 'Platform Engineer, synthetic e2e job for interview rounds.',
          synthetic: true,
        });
        const saved = await jobs.saveRubric(ctx, job.id, {
          successStatement: 'Runs reliable services.',
          competencies: [competency('System design', 50), competency('Debugging', 50)],
        });
        const sent = await jobs.submitRubric(ctx, saved.id);
        await jobs.approveRubric(ctx, sent.id, sent.revision);
        const { applicationId } = await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName: `Priya Nair ${theme}`,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        const { interviewId } = await interviews.createInterview(ctx, {
          applicationId,
          round: 1,
          interviewerUserId: made.creatorUserId,
          competencyIds: [],
        });
        // Held and submitted: the scorecard submit itself is submit-scorecard.spec.ts's.
        await ctx.tx.execute(sql`update interviews.interview set status = 'completed' where id = ${interviewId}`);
        jobOf.set(theme, job.id);
      }
    });
  } finally {
    await db.$client.end();
  }
});

/** The Interviews list's tabs, by keyboard: arrow keys move between them, as interviews.spec.ts does. */
async function showTab(page: Page, to: 'Ongoing' | 'Completed') {
  await page.getByRole('radio', { name: /^(Ongoing|Completed)/, checked: true }).focus();
  await page.keyboard.press(to === 'Completed' ? 'ArrowRight' : 'ArrowLeft');
  await expect(page.getByRole('radio', { name: new RegExp(`^${to}`) })).toBeChecked();
}

const round = (page: Page, n: number) =>
  page
    .getByRole('region', { name: 'Interview rounds' })
    .getByRole('listitem')
    .nth(n - 1);

for (const theme of themes) {
  test(`Scenario: Plan the job's rounds and the next round, by keyboard, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: creator });
    await page.goto(`/app/jobs/${jobOf.get(theme)}/interviews`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    // Scenario: A job with no plan of its own starts from three rounds on the candidate's evidence gaps.
    const editor = page.getByRole('region', { name: 'Interview rounds' });
    await expect(editor.getByText('Three standard rounds until you change them.')).toBeVisible();
    await expect(editor.getByRole('listitem')).toHaveCount(3);
    await expectAccessible(page);

    // Scenario: Name each round, choose how it is held and what it tests; a screen may test nothing.
    await expect(async () => {
      await round(page, 1).getByLabel('Name').fill('Phone screen');
      await expect(round(page, 1).getByLabel('Name')).toHaveValue('Phone screen', { timeout: 1000 });
    }).toPass();
    await round(page, 1).getByLabel('How it is held').selectOption('Phone');
    await round(page, 1).getByRole('radio', { name: 'No competencies (a screen)' }).check();
    await round(page, 2).getByLabel('Name').fill('Technical');
    await round(page, 2).getByLabel('How it is held').selectOption('In person');
    await round(page, 2).getByRole('radio', { name: 'Competencies I choose' }).check();
    await round(page, 2).getByRole('checkbox', { name: 'Debugging' }).uncheck();
    // A round the page loaded, moved by keyboard: the focus follows it (its ids came from the server's HTML).
    await round(page, 3).getByRole('button', { name: 'Move up, Round 3' }).focus();
    await page.keyboard.press('Enter');
    await expect(round(page, 2).getByRole('button', { name: 'Move up, Round 2' })).toBeDisabled();
    await expect(round(page, 2).getByRole('button', { name: 'Move down, Round 2' })).toBeFocused();
    await expect(round(page, 3).getByLabel('Name')).toHaveValue('Technical');
    await page.keyboard.press('Enter');
    await expect(round(page, 2).getByLabel('Name')).toHaveValue('Technical');
    await editor.getByRole('button', { name: 'Add a round' }).click();
    await expect(editor.getByRole('listitem')).toHaveCount(4);
    await round(page, 4).getByLabel('Name').fill('Panel');
    // Moved up by keyboard: the focus follows the round, so the next press moves it again.
    await round(page, 4).getByRole('button', { name: 'Move up, Round 4' }).focus();
    await page.keyboard.press('Enter');
    await expect(round(page, 3).getByLabel('Name')).toHaveValue('Panel');
    await expect(round(page, 3).getByRole('button', { name: 'Move up, Round 3' })).toBeFocused();
    // Round 1 already has an interview, so it stays in its place.
    await expect(round(page, 1)).toContainText('Has interviews, so it stays in this place.');
    await expect(round(page, 1).getByRole('button', { name: 'Remove Round 1' })).toBeDisabled();
    await expect(round(page, 2).getByRole('button', { name: 'Move up, Round 2' })).toBeDisabled();
    await expectAccessible(page);

    // Saved by keyboard; it decides nothing and contacts nobody.
    await editor.getByRole('button', { name: 'Save rounds' }).focus();
    await page.keyboard.press('Enter');
    await expect(editor.getByRole('status')).toHaveText('Rounds saved.');
    await page.reload();
    await expect(editor.getByText("This job's own rounds.")).toBeVisible();
    await expect(round(page, 2).getByLabel('Name')).toHaveValue('Technical');
    await expect(round(page, 2).getByRole('checkbox', { name: 'System design' })).toBeChecked();
    await expect(round(page, 2).getByRole('checkbox', { name: 'Debugging' })).not.toBeChecked();

    // Scenario: Plan the next round of a held interview, from the job's plan; nobody is contacted.
    await showTab(page, 'Completed');
    const plan = page.getByRole('button', { name: `Plan Technical for Priya Nair ${theme}` });
    await plan.click();
    await showTab(page, 'Ongoing');
    const row = page.getByRole('row').filter({ hasText: `Priya Nair ${theme}` });
    await expect(row.getByRole('cell').nth(1)).toHaveText('Technical');
    await expect(row.getByRole('cell').nth(4)).toHaveText('Not scheduled yet');
    await expect(row.getByRole('cell').nth(5)).toHaveText('System design');
    // Planned once: the held interview offers no second one.
    await showTab(page, 'Completed');
    await expect(plan).toHaveCount(0);
    await expectAccessible(page);

    // Scenario: A round that already has interviews cannot be removed or moved: Round 2 has one now.
    await page.reload();
    await expect(round(page, 2).getByRole('button', { name: 'Remove Round 2' })).toBeDisabled();
    await expect(round(page, 3).getByRole('button', { name: 'Move up, Round 3' })).toBeDisabled();
    await expect(round(page, 4).getByRole('button', { name: 'Remove Round 4' })).toBeEnabled();
  });
}

test('Scenario: An admin sets the rounds every new job starts with', async ({ page }) => {
  await signIn(page, { email: defaults });
  await page.goto('/app/settings');
  await page.getByRole('link', { name: 'Interview rounds' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Interview rounds' })).toBeVisible();
  const editor = page.getByRole('region', { name: 'Interview rounds' });
  await expect(editor.getByText('The rounds every new job starts with.', { exact: false })).toBeVisible();
  // The default belongs to no scoring guide, so a round tests the gaps or nothing.
  await expect(round(page, 1).getByRole('radio', { name: 'Competencies I choose' })).toHaveCount(0);
  await expect(async () => {
    await round(page, 1).getByLabel('Name').fill('Recruiter screen');
    await expect(round(page, 1).getByLabel('Name')).toHaveValue('Recruiter screen', { timeout: 1000 });
  }).toPass();
  await editor.getByRole('button', { name: 'Save rounds' }).click();
  await expect(editor.getByRole('status')).toHaveText('Rounds saved.');
  await expectAccessible(page);
});
