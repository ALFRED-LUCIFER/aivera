import { randomUUID } from 'node:crypto';
import { withWorkspace } from '@credalent/db/with-workspace';
import { createDb } from '@credalent/db/client';
import { expect, test } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, PIA } from './workspaces.ts';

// AIV-P1-127 (ADR-012): "Scoring quality" at /ops/quality, aggregates only. Other specs rate AI output in parallel, so
// this one makes its own workspace with 3 verdicts, as recordAiFeedback stores them, and finds its row by name. Synthetic
// workspaces and people only (personas.md).
const NAME = `Sample Logistics ${Date.now()}`;
let creator = '';

test.beforeAll(async () => {
  creator = `omar.agency+quality-${Date.now()}@example.com`;
  const { workspaceId } = await approvedWorkspace(creator, NAME);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    await withWorkspace(db, workspaceId, async (tx) => {
      for (const verdict of ['helpful', 'helpful', 'not_helpful'])
        await tx.execute(sql`insert into assessment.ai_feedback (id, workspace_id, job_id, subject_kind, subject_id,
            template_version, deployment, verdict, reason_code, actor_id, created_at, updated_at)
          values (${randomUUID()}, ${workspaceId}, ${randomUUID()}, 'ranking', ${randomUUID()}, null, null, ${verdict},
            ${verdict === 'helpful' ? null : 'unclear'}, ${randomUUID()}, now(), now())`);
    });
  } finally {
    await db.$client.end();
  }
});

for (const theme of themes) {
  test(`Scenario: An operator reads the signals, and a small workspace reads "Too few to show", axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: PIA });
    const response = await page.goto('/ops/quality');
    expect(response?.status()).toBe(200);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page).toHaveTitle('Scoring quality');
    await expect(page.getByRole('heading', { level: 1, name: 'Scoring quality' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Scoring quality' })).toHaveAttribute('aria-current', 'page');
    for (const label of ['Helpful', 'Corrected', 'Interviews confirming prior evidence'])
      await expect(page.getByText(label, { exact: true }).first()).toBeVisible();
    await expect(page.getByRole('table', { name: 'AI feedback by prompt version and deployment' })).toBeVisible();

    // Scenario: Small numbers are hidden: 3 signals show no number, not even the count.
    const row = page.getByRole('table', { name: 'AI quality signals by workspace' }).getByRole('row', { name: NAME });
    await expect(row).toContainText('Too few to show');
    await expect(row).not.toContainText(/\d+%|\b3\b/);

    // Scenario: Aggregates only: nothing on the page names a person, a job or a question (the message catalogue the
    // page ships holds sample job titles, so the rendered text is checked, not the HTML).
    const text = await page.getByRole('main').innerText();
    expect(
      text.match(/omar\.agency|@example\.com|Senior AI Engineer|Daniel Novak|Sara Al Qahtani|\?/)?.[0],
    ).toBeUndefined();
    await expectAccessible(page);
  });
}

test('Scenario: Only platform operators: a workspace admin gets the 403 page and no data', async ({ page }) => {
  await signIn(page, { email: creator });
  const response = await page.goto('/ops/quality');
  expect(response?.status()).toBe(403);
  const html = (await response?.text()) ?? '';
  expect(html.match(/Too few to show|Interviews confirming|By prompt version/)?.[0]).toBeUndefined();
  await expect(page.getByRole('heading', { name: 'Scoring quality' })).toHaveCount(0);
});
