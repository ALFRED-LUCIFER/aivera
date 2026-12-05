import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db/client';
import { portalPath, type EvidenceContract } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';

// AIV-P1-041, a step of J2: the candidate answers an evidence request on the upload portal, with no account. Youssef
// Aziz has two open claims on Senior AI Engineer in AP's workspace "Demo" (seed.ts); each test sends him a fresh request
// as AP would (AIV-P1-039's send, called on the module here) and opens its link. Sara's request stays the AIV-P1-038
// preview's draft. This harness has no Blob storage, so the file step of "Sharing a link and a file" is proven against
// Azurite in tests/integration/src/evidence-portal.test.ts; here a link is shared for each item.
const AP = 'ap@example.com';
const ARABIC_CLAIM = 'I built a Gulf Arabic evaluation set for our assistant.';
const COST_CLAIM = 'I cut cost per request by 40%.';
const DONE = 'Thank you, Youssef. Your evidence has gone to the hiring team for Senior AI Engineer.';
const GONE = 'This link has expired. Reply to the email and the recruiter will send a new one.';
const SENT = 'Your evidence has gone to the hiring team';

// Tests in this file share Youssef's one open request: like every file here (no fullyParallel), they run in order.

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

/** A fresh request to Youssef for Senior AI Engineer, sent: its id and the link's token. Any earlier one is closed. */
const sendToYoussef = () =>
  asAp(async (ctx, evidence) => {
    const [ids] = await ctx.tx.execute<{ candidateId: string; jobId: string }>(sql`
      select (select id from candidates.person where display_name = 'Youssef Aziz') as "candidateId",
             (select id from jobs.job where title = 'Senior AI Engineer') as "jobId"`);
    const { candidateId = '', jobId = '' } = ids ?? {};
    const open = await evidence.getOpenRequest(ctx, candidateId, jobId);
    if (open) await evidence.closeRequest(ctx, open.id);
    const draft = await evidence.createDraftRequest(ctx, { candidateId, jobId });
    const { portalToken } = await evidence.sendRequest(
      ctx,
      draft.id,
      { message: 'Hi, a link please.', followUp: false },
      async () => ({ messageId: crypto.randomUUID() }),
    );
    return { requestId: draft.id, token: portalToken };
  });

const statusOf = (requestId: string) =>
  asAp(async (ctx) => {
    const [row] = await ctx.tx.execute<{ status: string }>(
      sql`select status from evidence.request where id = ${requestId}`,
    );
    return row?.status;
  });

/** The item card whose claim is `claim`. */
const item = (page: Page, claim: string) => page.getByRole('region').filter({ hasText: claim });

for (const theme of themes)
  test(`Scenario: Opening the link: his two items, the request marked "opened", nothing else shown, axe passes (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const { requestId, token } = await sendToYoussef();
    await page.goto(portalPath(token));
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Youssef, show us the work behind two things you told us' }),
    ).toBeVisible();
    await expect(page.getByText('Evidence request · Senior AI Engineer')).toBeVisible();
    await expect(page.getByRole('main')).toContainText(
      'Sharing nothing does not remove you from consideration. Those points are simply discussed in the interview.',
    );
    for (const [claim, competency] of [
      [ARABIC_CLAIM, 'Arabic and bilingual NLP'],
      [COST_CLAIM, 'Cost and reliability'],
    ] as const) {
      const card = item(page, claim);
      await expect(card.getByRole('heading', { level: 2 })).toHaveText(new RegExp(`^[12]\\. ${competency}$`));
      await expect(card).toContainText(`What you told us: in your words ${claim}`);
      await expect(card.getByRole('textbox', { name: 'Link to the work' })).toBeVisible();
      await expect(card.getByRole('button', { name: 'Upload a file' })).toBeVisible();
      await expect(card.getByText('PDF, image or document, up to 20 MB.')).toBeVisible();
      await expect(
        card.getByRole('checkbox', { name: 'I cannot share this. I would rather walk through it in the interview.' }),
      ).toBeVisible();
    }
    await expect(page.getByRole('main')).toContainText(
      'Please remove anything confidential to your employer. Only the hiring team for this job sees what you share, and you can ask for it to be deleted.',
    );
    await expect(page.getByRole('button', { name: 'Send to the hiring team' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save and finish later' })).toBeVisible();
    // Scenario: Nothing beyond the request is visible: no score, ranking, recruiter or other candidate.
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/score|rank|of 100|Sara|Daniel|ap@example|Demo/i);
    // Never indexed, and the link is not sent on as a referrer.
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'no-referrer');
    expect(await statusOf(requestId)).toBe('opened');
    await expectAccessible(page);
  });

test('Scenario: Choosing to discuss in the interview, by keyboard only: that item needs no link, and the request counts as answered', async ({
  page,
}) => {
  const { requestId, token } = await sendToYoussef();
  await page.goto(portalPath(token));
  const send = page.getByRole('button', { name: 'Send to the hiring team' });
  // Nothing given: every item still needs something.
  await send.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toContainText(
    'For each item, add a link or a file, or tick that you would rather walk through it in the interview.',
  );
  const arabic = item(page, ARABIC_CLAIM);
  await arabic.getByRole('checkbox').focus();
  await page.keyboard.press('Space');
  await expect(arabic.getByRole('checkbox')).toBeChecked();
  await item(page, COST_CLAIM).getByRole('textbox', { name: 'Link to the work' }).focus();
  await page.keyboard.type('https://work.credalent.example/youssef/cost-per-request');
  await send.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: DONE })).toBeVisible();
  await expect(page.getByText('You will hear from the recruiter about next steps.')).toBeVisible();
  expect(await statusOf(requestId)).toBe('answered');
  // Sent: the link now offers only "Delete what I sent" (AIV-P1-042), nothing to send again.
  await page.goto(portalPath(token));
  await expect(page.getByRole('heading', { level: 1, name: SENT })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send to the hiring team' })).toHaveCount(0);
  await expect(page.getByRole('textbox')).toHaveCount(0);
});

/** Youssef answers his fresh request through the module, as the portal's send does: a link and the interview choice. */
const answered = async () => {
  const { requestId, token } = await sendToYoussef();
  const [ids] = await asAp((ctx) =>
    ctx.tx.execute<{ cost: string; arabic: string }>(sql`
      select (select competency_id from evidence.request_item where request_id = ${requestId} and claim = ${COST_CLAIM})
               as cost,
             (select competency_id from evidence.request_item where request_id = ${requestId} and claim = ${ARABIC_CLAIM})
               as arabic`),
  );
  const portal = await import('@credalent/evidence/composition');
  const db = createDb(databaseUrl, { max: 2 });
  try {
    const sent = await portal
      .createEvidencePortal({
        db,
        readPerson: async () => null,
        readJobTitle: async () => null,
        readCompetencies: async () => [],
        cleanPortalFile: async () => false,
        workspaceActive: async () => true,
        deletePortalFiles: async () => 0,
        audit: createAudit(db),
      })
      .saveAnswers(
        token,
        [
          {
            competencyId: ids?.cost ?? '',
            link: 'https://work.credalent.example/youssef/cost',
            fileId: null,
            interview: false,
          },
          { competencyId: ids?.arabic ?? '', link: null, fileId: null, interview: true },
        ],
        true,
      );
    expect(sent).toBe('sent');
  } finally {
    await db.$client.end();
  }
  return { requestId, token };
};

for (const theme of themes)
  test(`Scenario: Deletion on request (AIV-P1-042): he asks, by keyboard, for what he sent to be deleted, and it is, audited without its contents (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const { requestId, token } = await answered();
    await page.goto(portalPath(token));
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('heading', { level: 1, name: SENT })).toBeVisible();
    await expectAccessible(page);
    await page.getByRole('button', { name: 'Delete what I sent' }).focus();
    await page.keyboard.press('Enter');
    // Asked first; "Keep it" goes back, and nothing is deleted.
    await expect(page.getByRole('group', { name: 'Delete what you sent? This cannot be undone.' })).toBeVisible();
    await page.getByRole('button', { name: 'Keep it' }).click();
    await page.getByRole('button', { name: 'Delete what I sent' }).click();
    await page.getByRole('button', { name: 'Delete it' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status').filter({ hasText: 'What you sent has been deleted.' })).toBeVisible();
    await expectAccessible(page);
    const [left] = await asAp((ctx) =>
      ctx.tx.execute<{ answers: number; audits: number; after: string }>(sql`
        select (select count(*)::int from evidence.request_answer where request_id = ${requestId}) as answers,
               (select count(*)::int from audit.entry where action = 'evidence_request.submission_deleted'
                  and subject_id = ${requestId}) as audits,
               (select after::text from audit.entry where action = 'evidence_request.submission_deleted'
                  and subject_id = ${requestId} limit 1) as after`),
    );
    expect(left).toMatchObject({ answers: 0, audits: 1 });
    expect(left?.after).not.toMatch(/work\.credalent\.example|cost/);
    // Opened again, the link says it was deleted and offers nothing more.
    await page.goto(portalPath(token));
    await expect(page.getByText('What you sent has been deleted.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete what I sent' })).toHaveCount(0);
  });

for (const theme of themes)
  test(`Scenario: The recruiter is told (AIV-P1-042): once his answers are read, My desk shows "Youssef Aziz answered your evidence request" (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const { requestId } = await answered();
    await signIn(page, { email: AP });
    // Not before processing finishes: the worker has not turned his answers into evidence yet.
    await page.goto('/app');
    await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
    await expect(page.getByText('Youssef Aziz answered your evidence request')).toHaveCount(0);
    // The worker's step (evidence.request.answered), as it records it: this harness runs no worker.
    await asAp((ctx) => ctx.tx.execute(sql`update evidence.request set ingested_at = now() where id = ${requestId}`));
    await page.goto('/app');
    // AIV-P1-266: an action card on My desk.
    await expect(page.getByText('Youssef Aziz answered your evidence request')).toBeVisible();
    const row = page.getByRole('listitem').filter({ hasText: 'Youssef Aziz answered your evidence request' });
    await expect(row).toContainText('Senior AI Engineer');
    await expectAccessible(page);
    await row.getByRole('link', { name: 'Open Youssef Aziz’s evidence' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/candidates\/[0-9a-f-]{36}\?job=[0-9a-f-]{36}$/);
  });

test('Scenario: Sharing a link: a link for each item, sent to the hiring team', async ({ page }) => {
  const { requestId, token } = await sendToYoussef();
  await page.goto(portalPath(token));
  await item(page, ARABIC_CLAIM)
    .getByRole('textbox', { name: 'Link to the work' })
    .fill('https://work.credalent.example/youssef/gulf-arabic-eval');
  await item(page, COST_CLAIM)
    .getByRole('textbox', { name: 'Link to the work' })
    .fill('https://work.credalent.example/youssef/cost-dashboard');
  await page.getByRole('button', { name: 'Send to the hiring team' }).click();
  await expect(page.getByText(DONE)).toBeVisible();
  expect(await statusOf(requestId)).toBe('answered');
});

test('Scenario: The upload page note (AIV-P1-286): a note answers an item, by keyboard, and is stored as his answer', async ({
  page,
}) => {
  const { requestId, token } = await sendToYoussef();
  await page.goto(portalPath(token));
  const note = 'I wrote the Gulf Arabic set with two annotators and measured agreement before each release.';
  const field = item(page, ARABIC_CLAIM).getByRole('textbox', { name: 'A short note on how you did it (optional)' });
  await expect(field).toHaveAccessibleDescription(
    'Up to 2,000 characters. A note is read as your own account until the work behind it is seen.',
  );
  await field.focus();
  await page.keyboard.type(`  ${note}  `);
  await item(page, COST_CLAIM)
    .getByRole('textbox', { name: 'Link to the work' })
    .fill('https://work.credalent.example/youssef/cost-dashboard');
  await page.getByRole('button', { name: 'Send to the hiring team' }).click();
  await expect(page.getByText(DONE)).toBeVisible();
  expect(await statusOf(requestId)).toBe('answered');
  const notes = await asAp(async (ctx) =>
    [
      ...(await ctx.tx.execute<{ note: string | null }>(
        sql`select note from evidence.request_answer where request_id = ${requestId} and note is not null`,
      )),
    ].map((r) => r.note),
  );
  expect(notes).toEqual([note]);
});

test('Scenario: File too large: a 25 MB file shows "Files can be up to 20 MB" and nothing is uploaded', async ({
  page,
}) => {
  const { token } = await sendToYoussef();
  await page.goto(portalPath(token));
  const card = item(page, ARABIC_CLAIM);
  const calls: string[] = [];
  page.on('request', (r) => r.method() === 'POST' && calls.push(r.url()));
  const chooser = page.waitForEvent('filechooser');
  await card.getByRole('button', { name: 'Upload a file' }).click();
  await (
    await chooser
  ).setFiles({ name: 'evaluation-set.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(25 * 1024 * 1024, 0x20) });
  await expect(card.getByText('Files can be up to 20 MB.')).toBeVisible();
  // No upload was asked for: no server action ran and no file row exists.
  expect(calls).toEqual([]);
});

test('Scenario: Save and finish later: the link is still there when he opens the link again', async ({ page }) => {
  const { requestId, token } = await sendToYoussef();
  await page.goto(portalPath(token));
  const link = 'https://work.credalent.example/youssef/gulf-arabic-eval';
  await item(page, ARABIC_CLAIM).getByRole('textbox', { name: 'Link to the work' }).fill(link);
  await page.getByRole('button', { name: 'Save and finish later' }).click();
  await expect(page.getByText('Saved. Open the link in the email again to finish.')).toBeVisible();
  await page.goto(portalPath(token));
  await expect(item(page, ARABIC_CLAIM).getByRole('textbox', { name: 'Link to the work' })).toHaveValue(link);
  expect(await statusOf(requestId)).toBe('opened');
});

test('Scenario: Expired or wrong link: the safe message, and no candidate or job name', async ({ page }) => {
  const { token } = await sendToYoussef();
  await asAp((ctx) =>
    ctx.tx.execute(sql`update evidence.portal_token set expires_at = now() - interval '1 day'
      where token_hash = encode(sha256(${token}::bytea), 'hex')`),
  );
  for (const link of [portalPath(token), portalPath('A'.repeat(43)), portalPath('not-a-token')]) {
    await page.goto(link);
    await expect(page.getByText(GONE)).toBeVisible();
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(/Youssef|Senior AI Engineer|Gulf Arabic/);
  }
  await expectAccessible(page);
});

for (const theme of themes)
  test(`Scenario: See what she will see (AIV-P1-038): the portal in preview mode with her two items and no submit button (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await page.goto('/app/jobs');
    await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
    await page.getByRole('table', { name: 'Ranked candidates' }).getByRole('link', { name: 'Sara Al Qahtani' }).click();
    await page.getByRole('button', { name: 'Request evidence' }).click();
    const preview = page.getByRole('region', { name: 'Preview: evidence request to Sara Al Qahtani' });
    await expect(preview).toBeVisible();
    await preview.getByRole('link', { name: 'See what Sara will see' }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]{36}\/requests\/[0-9a-f-]{36}\/preview$/);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const requestId = page.url().split('/').at(-2) ?? '';
    await expect(
      page.getByRole('heading', { level: 1, name: 'Sara, show us the work behind two things you told us' }),
    ).toBeVisible();
    await expect(page.getByText('Preview: the page Sara sees from the link in the email.')).toBeVisible();
    await expect(
      page.getByRole('region').filter({ has: page.getByRole('textbox', { name: 'Link to the work' }) }),
    ).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Send to the hiring team' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save and finish later' })).toHaveCount(0);
    // Nothing is recorded: still a draft, never opened.
    expect(await statusOf(requestId)).toBe('draft');
    await expectAccessible(page);
  });

/** Sara's open request for Senior AI Engineer (a draft, made if the preview spec has not made it yet) and another job. */
const saraRequest = () =>
  asAp(async (ctx, evidence) => {
    const [ids] = await ctx.tx.execute<{ candidateId: string; jobId: string; otherJobId: string }>(sql`
      select (select id from candidates.person where display_name = 'Sara Al Qahtani' and merged_into_id is null)
               as "candidateId",
             (select id from jobs.job where workspace_id = ${ctx.workspaceId} and title = 'Senior AI Engineer') as "jobId",
             (select id from jobs.job where workspace_id = ${ctx.workspaceId} and title = 'Staff Backend Engineer')
               as "otherJobId"`);
    const { candidateId = '', jobId = '', otherJobId = '' } = ids ?? {};
    const open =
      (await evidence.getOpenRequest(ctx, candidateId, jobId)) ??
      (await evidence.createDraftRequest(ctx, { candidateId, jobId }));
    return { requestId: open.id, jobId, otherJobId };
  });

const FORBIDDEN = 'You do not have access to this. Ask your workspace admin.';
// The jobs area's 404 (app/jobs/(job)/not-found.tsx), which a page's notFound() reaches too.
const NOT_FOUND = 'Job not found';
const previewOf = (jobId: string, requestId: string) => `/app/jobs/${jobId}/requests/${requestId}/preview`;

// SAFETY: mutation check: removed `authorize(ctx, 'candidate.view')` from getRequest -> the hiring owner's case failed
// (the interviewer, granted no job, is refused by the job layout first)
for (const [who, email, name] of [
  ["the job's hiring owner", 'head.engineering@example.com', 'Head of Engineering'],
  ['an interviewer', 'noor.panel@example.com', 'noor.panel'],
] as const)
  test(`the preview is refused to ${who}: the 403 page, and nothing of the request`, async ({ page }) => {
    const { requestId, jobId } = await saraRequest();
    await signIn(page, { email, name });
    await page.goto(previewOf(jobId, requestId));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByText('show us the work')).toHaveCount(0);
  });

// SAFETY: mutation check: dropped `request?.jobId === jobId` from loadPortalPreview -> this test failed
test("the preview of a request under another job, or from another workspace's member, is not found", async ({
  page,
}) => {
  const { requestId, jobId, otherJobId } = await saraRequest();
  await signIn(page, { email: AP });
  await page.goto(previewOf(otherJobId, requestId));
  await expect(page.getByRole('heading', { level: 1, name: NOT_FOUND })).toBeVisible();
  // Alex runs another workspace ("Demo Hiring Co"): AP's job and request do not exist there.
  await page.context().clearCookies();
  await signIn(page, { email: 'alex@example.com', name: 'Alex Recruiter' });
  await page.goto(previewOf(jobId, requestId));
  await expect(page.getByRole('heading', { level: 1, name: NOT_FOUND })).toBeVisible();
  await expect(page.getByText('show us the work')).toHaveCount(0);
});
