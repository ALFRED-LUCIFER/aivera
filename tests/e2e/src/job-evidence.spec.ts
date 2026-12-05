import { createAudit } from '@credalent/audit/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { syntheticUser } from './workspaces.ts';

// AIV-P1-105, a step of J2: Evidence by competency for Senior AI Engineer in AP's workspace "Demo" (seed.ts). The seed's
// eight ranked candidates, not the artboard's 64: Sara's cells follow her seeded evidence (Strong, Strong, Medium,
// Medium, Medium, Claim), Omar's result cites nothing yet ("No evidence" throughout) and his request went quiet. Other
// specs on this database draft or send requests and assess people, so those lines and counts take any value. An
// interviewer and a hiring owner granted the job are added here, in AP's workspace: signing in as a seeded member would
// rename them to the mocked tenant's name, which other specs read.
const AP = 'ap@example.com';
const COLUMNS = [
  'Candidate',
  'LLM systems in production needs 4',
  'Retrieval and evaluation needs 4',
  'Python service engineering needs 3',
  'Product judgement needs 3',
  'Cost and reliability needs 2',
  'Arabic and bilingual NLP needs 2',
  'Evidence request',
];

let interviewer: string;
let owner: string;

test.beforeAll(async () => {
  interviewer = `rami+evidence-${Date.now()}@example.com`;
  owner = `hana+evidence-${Date.now()}@example.com`;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    const [ap] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${AP}`);
    const apId = ap?.id ?? '';
    const workspaceId = (await workspaces.activeWorkspace(apId)) ?? '';
    for (const [email, role] of [
      [interviewer, 'interviewer'],
      [owner, 'hiring_owner'],
    ] as const) {
      const userId = await syntheticUser(db, email);
      await withWorkspace(db, workspaceId, (tx) =>
        tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${workspaceId}, ${userId}, ${role}, 'active')`),
      );
      await workspaces.withWorkspace({ userId: apId }, workspaceId, async (ctx) => {
        const [job] = await ctx.tx.execute<{ id: string }>(
          sql`select id from jobs.job where title = 'Senior AI Engineer' and workspace_id = ${workspaceId}`,
        );
        await workspaces.grantJobAccess(ctx, { userId, jobId: job?.id ?? '' });
      });
      await workspaces.switchWorkspace({ userId }, workspaceId);
    }
  } finally {
    await db.$client.end();
  }
});

/** Opens the job from the Jobs list, then its Evidence stage; returns the job id. */
async function openEvidence(page: Page, title = 'Senior AI Engineer') {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: title }).click();
  await page
    .getByRole('navigation', { name: 'Stages of this job' })
    .getByRole('link', { name: /^\d?Evidence/ })
    .click();
  await expect(page).toHaveURL(/\/evidence$/);
  return /\/app\/jobs\/([0-9a-f-]+)\//.exec(page.url())?.[1] ?? '';
}

const matrix = (page: Page) => page.getByRole('table', { name: 'Evidence by competency, in ranking order' });
const row = (page: Page, name: string) => matrix(page).getByRole('row', { name: new RegExp(`^${name}`) });

test('Scenario: The matrix for Senior AI Engineer', async ({ page }) => {
  await signIn(page, { email: AP });
  await openEvidence(page);
  await expect(page).toHaveTitle('Senior AI Engineer: Evidence · Credalent');
  await expect(page.getByRole('heading', { level: 2, name: 'Evidence by competency' })).toBeVisible();
  await expect(matrix(page).getByRole('columnheader')).toHaveText(COLUMNS);
  const sara = row(page, 'Sara Al Qahtani');
  await expect(sara.getByRole('link')).toHaveText(['Strong', 'Strong', 'Medium', 'Medium', 'Medium', 'Claim']);
  await expect(sara.getByRole('link').first()).toHaveAccessibleName(
    'Sara Al Qahtani, LLM systems in production: Strong',
  );
  // Other specs draft or send Sara's request.
  await expect(sara.getByRole('cell').last()).toHaveText(
    /^(Not requested yet|Not needed|Draft ready|Sent \d{1,2} \w{3}.*)$/,
  );
  // The first seven rows, as the ranking shows them: Omar is eighth or later, behind "Show all".
  await expect(matrix(page).getByRole('row')).toHaveCount(8);
  await expect(
    page.getByText(/^Showing 7 of \d+\. Thinnest column: .+, backed for \d+ of the top \d+\.$/),
  ).toBeVisible();
  await page.getByRole('button', { name: /^Show all \d+$/ }).click();
  const omar = row(page, 'Omar Al Suwaidi');
  await expect(omar.getByRole('link')).toHaveText(Array.from({ length: 6 }, () => 'No evidence'));
  await expect(omar.getByRole('cell').last()).toHaveText('Sent 10 Nov · no reply');
});

test('Scenario: A claim is a gap, not a failure', async ({ page }) => {
  await signIn(page, { email: AP });
  await openEvidence(page);
  const gaps = matrix(page).getByRole('link', { name: /: (Claim|No evidence)$/ });
  await expect(gaps.first()).toBeVisible();
  // No segment of a gap's meter is filled, and nothing in the matrix reads as a failure.
  await expect(gaps.locator('.bg-text')).toHaveCount(0);
  await expect(matrix(page)).not.toContainText(/fail/i);
  await expect(matrix(page).locator('[class*="err"]')).toHaveCount(0);
});

test('Scenario: A cell opens its evidence, and the matrix is keyboard reachable', async ({ page }) => {
  await signIn(page, { email: AP });
  const jobId = await openEvidence(page);
  const cell = row(page, 'Huda Al Mansoori').getByRole('link', {
    name: 'Huda Al Mansoori, Arabic and bilingual NLP: Strong',
  });
  // By keyboard, along Huda's row: her first cell, then five Tabs to Arabic and bilingual NLP, the sixth column.
  await row(page, 'Huda Al Mansoori').getByRole('link').first().focus();
  for (let i = 0; i < 5; i++) await page.keyboard.press('Tab');
  await expect(cell).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/candidates/[0-9a-f-]+\\?job=${jobId}#competency-[0-9a-f-]+$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Huda Al Mansoori' })).toBeVisible();
  // The profile opens at that competency's card, whether followed from here or loaded at that address.
  const card = page.locator(new URL(page.url()).hash);
  await expect(card).toHaveText(/^Arabic and bilingual NLP/);
  await expect(card).toBeInViewport();
  await expect(card).toBeFocused();
  await page.reload();
  await expect(card).toBeInViewport();
});

test('Scenario: Before the rubric is approved', async ({ page }) => {
  await signIn(page, { email: AP });
  await openEvidence(page, 'Senior Product Designer');
  await expect(page.getByText('Starts after scoring guide approval', { exact: true }).last()).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
});

test('Scenario: A hiring owner reads the matrix without the request column', async ({ page }) => {
  await signIn(page, { email: owner });
  await openEvidence(page);
  await expect(matrix(page).getByRole('columnheader')).toHaveText(COLUMNS.slice(0, -1));
});

test('Scenario: Interviewers do not see other candidates evidence', async ({ page }) => {
  await signIn(page, { email: AP });
  const jobId = await openEvidence(page);
  await page.context().clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: interviewer });
  // The page streams behind its loading state, so the refusal is the 403 page's content, not the response status.
  const response = await page.goto(`/app/jobs/${jobId}/evidence`);
  // SAFETY: mutation check: `evidence.matrix` replaced by `candidate.view` in assessment's evidenceByCompetency -> this test failed (the matrix rendered)
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  expect(await response?.text()).not.toMatch(/Sara Al Qahtani|Omar Al Suwaidi/);
  // The job itself stays open to them: only the other candidates' evidence is refused.
  expect((await page.goto(`/app/jobs/${jobId}/rubric`))?.status()).toBe(200);
});

test("Scenario: Another workspace's job", async ({ page }) => {
  await signIn(page, { email: AP });
  const jobId = await openEvidence(page);
  await page.context().clearCookies({ name: '__Host-credalent-session' });
  // Alex runs "Demo Hiring Co", another workspace.
  await signIn(page, { email: 'alex@example.com' });
  expect((await page.goto(`/app/jobs/${jobId}/evidence`))?.status()).toBe(404);
  await expect(page.getByText('This job does not exist or you do not have access.')).toBeVisible();
});

for (const theme of themes) {
  test(`axe passes on Evidence (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openEvidence(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page).toHaveTitle('Senior AI Engineer: Evidence · Credalent');
    await expect(matrix(page)).toBeVisible();
    await expectAccessible(page);
  });
}
