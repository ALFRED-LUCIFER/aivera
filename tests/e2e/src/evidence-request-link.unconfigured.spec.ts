import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db/client';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-204, J2 step 6 with outbound email off, as on dev and in the pilot (the "unconfigured" app): AP creates Maria
// Santos's evidence request from her profile and copies the upload-page link to send herself; the candidate answers
// through it. Maria has one open claim (a CV line) on Senior AI Engineer in AP's workspace "Demo" (seed.ts), and no
// other spec makes a request for her. This app has no fake model, so the template stands in and is rewritten first.
const AP = 'ap@example.com';
const MARIA = 'Maria Santos';
const MESSAGE = 'Hi Maria, could you share a link to the merchant help assistant you shipped?';
const CLAIM = 'Shipped a merchant help assistant used by 300 merchants.';
const GONE = 'This link has expired. Reply to the email and the recruiter will send a new one.';

/** Runs `work` as AP in Demo, on its own connection. */
async function asAp<T>(work: (ctx: WorkspaceContext, evidence: EvidenceContract) => Promise<T>) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const [user] = await db.execute<{ id: string }>(sql`select id from identity."user" where email = ${AP}`);
    const userId = user?.id ?? '';
    const workspaceId = (await workspaces.activeWorkspace(userId)) ?? '';
    return await workspaces.withWorkspace({ userId }, workspaceId, (ctx) =>
      work(ctx, createEvidence(workspaces, audit)),
    );
  } finally {
    await db.$client.end();
  }
}

/** Maria's and the job's ids, with any open request closed, so each test starts from "Request evidence". */
const freshMaria = () =>
  asAp(async (ctx, evidence) => {
    const [ids] = await ctx.tx.execute<{ candidateId: string; jobId: string }>(sql`
      select (select id from candidates.person where display_name = ${MARIA}) as "candidateId",
             (select id from jobs.job where title = 'Senior AI Engineer') as "jobId"`);
    const { candidateId = '', jobId = '' } = ids ?? {};
    // Her seeded CV line is not an open claim for this job; this one is, recorded once.
    const [held] = await ctx.tx.execute(
      sql`select 1 from evidence.item where candidate_id = ${candidateId} and excerpt = ${CLAIM}`,
    );
    if (!held) {
      const [competency] = await ctx.tx.execute<{ id: string }>(sql`
        select c.id from jobs.competency c join jobs.rubric_version v on v.id = c.rubric_version_id
        where v.job_id = ${jobId} and c.name = 'LLM systems in production' limit 1`);
      await evidence.recordEvidence(ctx, {
        candidateId,
        source: {
          kind: 'cv',
          label: 'CV',
          url: null,
          blobFileId: null,
          capturedAt: new Date('2026-11-14T08:00:00.000Z'),
          checkedAt: null,
          checkMethod: null,
        },
        items: [
          {
            excerpt: CLAIM,
            excerptSpan: 'page 1',
            provenance: 'claim',
            strength: 'supporting',
            limit: 'A claim until a document or a second source supports it.',
            competencies: [{ jobId, competencyId: competency?.id ?? '', level: 3 }],
          },
        ],
        synthetic: true,
      });
    }
    const open = await evidence.getOpenRequest(ctx, candidateId, jobId);
    if (open) await evidence.closeRequest(ctx, open.id);
    return { candidateId, jobId };
  });

/** Maria's open request as stored: status, channel, follow-ups, and the emails queued for it. */
const stored = (candidateId: string, jobId: string) =>
  asAp(async (ctx) => {
    const [row] = await ctx.tx.execute<{ id: string; status: string; channel: string; followUps: number }>(sql`
      select id, status, sent_channel as channel, follow_up_max_count as "followUps" from evidence.request
      where candidate_id = ${candidateId} and job_id = ${jobId} and status <> 'closed'`);
    const [emails] = await ctx.tx.execute<{ n: number }>(
      sql`select count(*)::int as n from notifications.message where caused_by::text = ${row?.id ?? ''}`,
    );
    return { status: row?.status, channel: row?.channel, followUps: row?.followUps, emails: emails?.n };
  });

/** Opens the request preview from Maria's profile, rewrites the template and creates the request by keyboard. */
async function createByLink(page: Page, { candidateId, jobId }: { candidateId: string; jobId: string }) {
  await page.goto(`/app/candidates/${candidateId}?job=${jobId}`);
  // The header's button; Maria's listed GitHub profile claim carries its own (AIV-P1-179).
  await page.getByRole('button', { name: 'Request evidence' }).first().click();
  const card = page.getByRole('region', { name: `Preview: evidence request to ${MARIA}` });
  await expect(card).toBeVisible();
  // Scenario: The preview offers to copy a link instead of a disabled send.
  await expect(card.getByRole('button', { name: 'Create request and copy link' })).toBeDisabled();
  await expect(card).toContainText('Nothing changes until you confirm.');
  await expect(page.getByRole('button', { name: 'Send request' })).toHaveCount(0);
  // AIV-P1-210: her CV lists a GitHub profile that could not be read (seed.ts): its own item, after her claim, which
  // AP keeps; the message no longer carries a separate sentence about it.
  const items = card.getByRole('region', { name: 'What it asks for' });
  // AIV-P1-187: her repositories are held at Medium for want of a login (seed.ts), so the login is asked last.
  await expect(items.getByRole('listitem')).toHaveText([
    `“${CLAIM}”`,
    'A public repository of your own work',
    'Confirm the GitHub login on your CV',
  ]);
  await expect(items.getByRole('checkbox', { name: 'A public repository of your own work' })).toBeChecked();
  await expect(card.getByRole('textbox', { name: 'Message' })).not.toHaveValue(/GitHub profile we could not open/);
  await card.getByRole('textbox', { name: 'Message' }).fill(MESSAGE);
  const confirm = card.getByRole('button', { name: 'Create request and copy link' });
  await confirm.focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('region', { name: `Evidence request to ${MARIA}` });
  await expect(panel).toContainText('Sent by you (link copied)');
  // AIV-P1-286: why it went by link.
  await expect(panel).toContainText('Sending email is off here.');
  await expect(panel).toContainText(`Shown once. Send it to ${MARIA} yourself. Credalent has not emailed it.`);
  const link = await panel.getByRole('textbox', { name: 'Link to the upload page' }).inputValue();
  expect(new URL(link).pathname).toMatch(/^\/r\/[A-Za-z0-9_-]{43,}$/);
  await expect(panel.getByRole('textbox', { name: 'Message to send with it' })).toHaveValue(MESSAGE);
  return { panel, link };
}

for (const theme of themes)
  test(`Scenario: Confirming creates the request and shows the link once, and the candidate answers through it (${theme})`, async ({
    page,
    context,
    browser,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const maria = await freshMaria();
    await signIn(page, { email: AP });
    const { panel, link } = await createByLink(page, maria);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // Keyboard path to both Copy buttons: the link field has focus, then its Copy, then the message and its Copy.
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Copy the link' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.getByText('Link copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Copy the message' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(panel.getByText('Message copied.')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(MESSAGE);
    await expectAccessible(page);
    // Sent by the person: nothing queued, and no automatic follow-up (follow-ups are emails).
    expect(await stored(maria.candidateId, maria.jobId)).toEqual({
      status: 'sent',
      channel: 'link',
      followUps: 0,
      emails: 0,
    });

    // Scenario: The candidate answers through the copied link, with no account.
    const candidate = await browser.newPage();
    try {
      await candidate.goto(link);
      await expect(candidate.getByRole('heading', { level: 1 })).toHaveText(
        'Maria, show us the work behind three things you told us',
      );
      await candidate
        .getByRole('region')
        .filter({ hasText: CLAIM })
        .getByRole('textbox', { name: 'Link to the work' })
        .fill('https://work.credalent.example/maria/assistant');
      // AIV-P1-210: the listed-profile slot, answered with the interview choice.
      await candidate
        .getByRole('region', { name: '2. A public repository of your own work' })
        .getByRole('checkbox', { name: 'I cannot share this. I would rather walk through it in the interview.' })
        .check();
      // AIV-P1-187: the request asks for her GitHub login, and it cannot be sent without one.
      await candidate.getByRole('textbox', { name: 'GitHub login' }).fill('maria-credalent-example');
      await candidate.getByRole('button', { name: 'Send to the hiring team' }).click();
      await expect(candidate.getByText(/^Thank you, Maria\./)).toBeVisible();
    } finally {
      await candidate.close();
    }
    expect((await stored(maria.candidateId, maria.jobId)).status).toBe('answered');
  });

for (const theme of themes)
  test(`Scenario: A lost link is replaced, never shown again: the old link opens nothing, the new one the upload page (${theme})`, async ({
    page,
    context,
    browser,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const maria = await freshMaria();
    await signIn(page, { email: AP });
    const { panel, link: lost } = await createByLink(page, maria);
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(panel).toHaveCount(0);

    await page.getByRole('button', { name: 'Request evidence' }).first().click();
    await expect(page.getByText('Sent by you (link copied)')).toBeVisible();
    await expect(page.getByText('Follow up yourself: Credalent does not chase a link you sent.')).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Make a new link' }).click();
    const card = page.getByRole('region', { name: `Preview: a new upload-page link for ${MARIA}` });
    await expect(card).toContainText('Nothing changes until you confirm.');
    await expectAccessible(page);
    await card.getByRole('button', { name: 'Make a new link' }).click();
    const fresh = await page
      .getByRole('region', { name: `Evidence request to ${MARIA}` })
      .getByRole('textbox', { name: 'Link to the upload page' })
      .inputValue();
    expect(fresh).not.toBe(lost);

    const candidate = await browser.newPage();
    try {
      await candidate.goto(lost);
      await expect(candidate.getByText(GONE)).toBeVisible();
      await candidate.goto(fresh);
      await expect(candidate.getByRole('button', { name: 'Send to the hiring team' })).toBeVisible();
    } finally {
      await candidate.close();
    }
  });
