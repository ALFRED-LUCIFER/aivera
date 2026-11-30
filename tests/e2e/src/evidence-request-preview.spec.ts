import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createAudit } from '@credalent/audit/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-038, a step of J2: "Request evidence" on Sara Al Qahtani's profile drafts a message for her and Senior AI
// Engineer and shows it as a preview. In AP's workspace "Demo" (seed.ts) her two open claims are the Gulf Arabic
// evaluation set (Round 1 notes) and the merchant help assistant (CV); the model is stubbed at the port: ai-fixtures.json
// answers the prompt that starts "Draft the asks of an evidence request" with a phrase for each, in either order.
// Nothing is sent: the draft stays a draft, with no event and no email queued.
const AP = 'ap@example.com';
const preview = (page: Page) => page.getByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });

/** Opens Sara's profile from Senior AI Engineer's ranking by keyboard; returns her candidate and job ids. */
async function openSara(page: Page) {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  await page.getByRole('table', { name: 'Ranked candidates' }).getByRole('link', { name: 'Sara Al Qahtani' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
  const url = new URL(page.url());
  return { candidateId: url.pathname.split('/').at(-1) ?? '', jobId: url.searchParams.get('job') ?? '' };
}

/** Opens the preview by keyboard and checks what it says. */
async function openPreview(page: Page) {
  await page.getByRole('button', { name: 'Request evidence' }).focus();
  await page.keyboard.press('Enter');
  const card = preview(page);
  await expect(card).toBeVisible();
  await expect(card.getByText('Not sent yet')).toBeVisible();
  const message = card.getByRole('textbox', { name: 'Message, drafted by Credalent' });
  await expect(message).toBeFocused();
  // Her two claims only, in the request's order, and the line the ticket asks for.
  await expect(message).toHaveValue(
    /^Hi Sara,\n\nTo complete your assessment for Senior AI Engineer, could you share anything that shows \(1\) the (?:Gulf Arabic evaluation set you described and \(2\) the merchant help assistant you shipped|merchant help assistant you shipped and \(2\) the Gulf Arabic evaluation set you described), for example a dashboard export, a document, or a short write-up\?\n\nA link or file is fine\. Please remove anything confidential to your employer\.$/,
  );
  await expect(card).toContainText(
    'Covers the 2 competencies that rest on claims. The candidate sees only this message.',
  );
  // Sending is on here (OUTBOUND): only a press sends (evidence-request-send.spec.ts).
  await expect(card.getByRole('button', { name: 'Send request' })).toBeEnabled();
  return card;
}

/** What the draft left in the database: its status, its events and the emails queued for it. */
async function leftBehind(candidateId: string, jobId: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [user] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${AP}`);
    const workspaceId = (await createWorkspaces(db, createAudit(db)).activeWorkspace(user?.id ?? '')) ?? '';
    return await withWorkspace(db, workspaceId, async (tx) => {
      const requests = await tx.execute<{ id: string; status: string }>(
        sql`select id, status from evidence.request where candidate_id = ${candidateId} and job_id = ${jobId}`,
      );
      // One open request per candidate and job (request_open_key).
      const id = requests[0]?.id ?? '';
      const events = await tx.execute(sql`select type from evidence.outbox where payload->>'requestId' = ${id}`);
      const emails = await tx.execute(sql`select id from notifications.message where caused_by::text = ${id}`);
      return { statuses: requests.map((r) => r.status), events: events.length, emails: emails.length };
    });
  } finally {
    await db.$client.end();
  }
}

test('Scenario: Cancel sends nothing: opened and cancelled by keyboard, the draft is not sent and no email is queued', async ({
  page,
}) => {
  await signIn(page, { email: AP });
  const sara = await openSara(page);
  await openPreview(page);
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
  // AIV-P1-168: focus goes back to the opener, not to <body>.
  await expect(page.getByRole('button', { name: 'Request evidence' })).toBeFocused();
  // SAFETY: mutation check: called evidence.sendRequest after drafting in openEvidenceRequest (auto-send on open) -> this test failed
  expect(await leftBehind(sara.candidateId, sara.jobId)).toEqual({ statuses: ['draft'], events: 0, emails: 0 });

  // Opened again, the same draft: Cancel closes it too.
  const card = await openPreview(page);
  await card.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Request evidence' })).toBeFocused();
  expect(await leftBehind(sara.candidateId, sara.jobId)).toEqual({ statuses: ['draft'], events: 0, emails: 0 });
});

for (const theme of themes) {
  test(`Scenario: Sara's preview: drafted for her and the role, axe passes (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openSara(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await openPreview(page);
    await expectAccessible(page);
  });
}
