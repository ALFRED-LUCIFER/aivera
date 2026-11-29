import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createAudit } from '@credalent/audit/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible } from './gallery.ts';

// AIV-P1-039, a step of J2: Daniel Novak's evidence request is sent from his profile, only on "Send request". In AP's
// workspace "Demo" (seed.ts) his one open claim is a CV line on Retrieval and evaluation; no fixture answers its draft,
// so the template stands in, quoting the claim as recorded, and cannot be sent until it is rewritten. Sara's request
// stays a draft for evidence-request-preview.spec.ts. The email is queued (OUTBOUND on); nothing is delivered here.
const AP = 'ap@example.com';
const DANIEL = 'Daniel Novak';
const preview = (page: Page) => page.getByRole('region', { name: `Preview: evidence request to ${DANIEL}` });

/** Runs `fn` in AP's "Demo" workspace, as the app does: row-level security on. */
async function inDemo<T>(fn: Parameters<typeof withWorkspace<T>>[2]) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [user] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${AP}`);
    const workspaceId = (await createWorkspaces(db, createAudit(db)).activeWorkspace(user?.id ?? '')) ?? '';
    return await withWorkspace(db, workspaceId, fn);
  } finally {
    await db.$client.end();
  }
}

/** Daniel's request as the database holds it, his stage and scores, and what the send queued. */
const state = (candidateId: string, jobId: string) =>
  inDemo(async (tx) => {
    const [request] = await tx.execute<{ id: string; status: string; message: string | null; followUps: number }>(
      sql`select id, status, message, follow_up_max_count as "followUps" from evidence.request
        where candidate_id = ${candidateId} and job_id = ${jobId} and status <> 'closed'`,
    );
    const id = request?.id ?? '';
    const count = async (query: ReturnType<typeof sql>) => (await tx.execute<{ n: number }>(query))[0]?.n ?? 0;
    const [application] = await tx.execute<{ stage: string }>(
      sql`select stage from intake.application where person_id = ${candidateId} and job_id = ${jobId}`,
    );
    const scores = await tx.execute(
      sql`select backed_score, upper_bound from assessment.result where candidate_id = ${candidateId} and job_id = ${jobId}`,
    );
    return {
      status: request?.status,
      message: request?.message,
      followUps: request?.followUps,
      emails: await count(sql`select count(*)::int as n from notifications.message where caused_by::text = ${id}`),
      tokens: await count(sql`select count(*)::int as n from evidence.portal_token where request_id = ${id}`),
      stage: application?.stage,
      scores: JSON.stringify(scores),
    };
  });

test('Scenario: Send one request: the template is rewritten, follow-up turned off, sent once by keyboard (light and dark, axe)', async ({
  page,
  context,
  baseURL,
}) => {
  // Daniel's email on record, as an applicant's would be once intake reads it.
  await inDemo((tx) =>
    tx.execute(sql`update candidates.person set emails = array['daniel.novak@example.com']
    where display_name = ${DANIEL}`),
  );
  await context.addCookies([{ name: 'theme', value: 'light', url: baseURL ?? '' }]);
  await signIn(page, { email: AP });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await page.getByRole('table', { name: 'Ranked candidates' }).getByRole('link', { name: DANIEL }).click();
  await expect(page.getByRole('heading', { level: 1, name: DANIEL })).toBeVisible();
  const url = new URL(page.url());
  const ids = [url.pathname.split('/').at(-1) ?? '', url.searchParams.get('job') ?? ''] as const;
  // Retry-safe: a request an earlier attempt sent is closed, and an open draft loses any message it saved, so this
  // attempt starts from the template.
  await inDemo(async (tx) => {
    await tx.execute(sql`update evidence.request set status = 'closed'
      where candidate_id = ${ids[0]} and job_id = ${ids[1]} and status <> 'draft'`);
    await tx.execute(sql`update evidence.request set message = null
      where candidate_id = ${ids[0]} and job_id = ${ids[1]} and status = 'draft'`);
  });

  for (const theme of ['light', 'dark'] as const) {
    if (theme === 'dark') {
      await context.addCookies([{ name: 'theme', value: 'dark', url: baseURL ?? '' }]);
      await page.reload();
    }
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await page.getByRole('button', { name: 'Request evidence' }).focus();
    await page.keyboard.press('Enter');
    await expect(preview(page).getByRole('textbox', { name: 'Message' })).toBeFocused();
    // SAFETY: mutation check: dropped `|| unedited` from confirmDisabled in EvidenceRequestPreview.tsx -> this test failed
    await expect(preview(page).getByRole('button', { name: 'Send request' })).toBeDisabled();
    await expect(preview(page)).toContainText('it cannot be sent as it stands');
    await expectAccessible(page);
  }
  const before = await state(...ids);
  expect(before).toMatchObject({ status: 'draft', emails: 0, tokens: 0 });

  // Rewritten in the recruiter's words, the follow-up unticked, and Send pressed twice, all by keyboard.
  const message = 'Hi Daniel,\n\nCould you share the evaluation report behind the answer accuracy figure?';
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(message);
  const followUp = preview(page).getByRole('checkbox', { name: 'Follow up automatically after 2 days, at most twice' });
  await expect(followUp).toBeChecked();
  await followUp.focus();
  await page.keyboard.press('Space');
  await expect(followUp).not.toBeChecked();
  const send = preview(page).getByRole('button', { name: 'Send request' });
  await expect(send).toBeEnabled();
  await send.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await expect(page.getByRole('status').filter({ hasText: 'Evidence request sent' })).toHaveText(
    `Evidence request sent to ${DANIEL}. Their assessment updates when they reply. Nothing else changed.`,
  );
  await expect(preview(page)).toHaveCount(0);
  await expectAccessible(page);
  // Scenario: Double click sends once; Follow-up turned off; her stage and scores unchanged.
  expect(await state(...ids)).toEqual({
    ...before,
    status: 'sent',
    message,
    followUps: 0,
    emails: 1,
    tokens: 1,
  });
});
