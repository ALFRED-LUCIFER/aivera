import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import type { IntakeContract } from '@credalent/intake';
import { createIntake } from '@credalent/intake/composition';
import { createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-231: the CV upload link's page, /app/upload/<token>, which ChatGPT or Claude hands a recruiter. Each link is
// issued here through the intake contract, as the get_cv_upload_link tool issues it, for Ayesha's "Platform Engineer"
// in a workspace of its own. This harness has no Blob storage, so no CV is stored: the batch through the link (its
// single use, its stored job, linkCleanCvs) is proven on PostgreSQL in tests/integration/src/mcp-upload-link.test.ts.
// The tool's result is asserted in apps/web/src/features/mcp/services/uploads.test.ts. Synthetic cast only.
const UNAVAILABLE = 'This upload link has expired or is not yours. Ask the assistant for a new one.';
const stamp = Date.now();
const AYESHA = `ayesha+upload-${stamp}@example.com`;
const ZAID = `zaid+upload-${stamp}@example.com`;
let ayesha: { workspaceId: string; creatorUserId: string };
let jobId: string;

/** Runs `work` with the intake contract on a clock `minutesAgo` in the past. */
async function withIntake<T>(work: (intake: IntakeContract) => Promise<T>, minutesAgo = 0) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const now = () => new Date(Date.now() - minutesAgo * 60_000);
    const audit = createAudit(db, now);
    const workspaces = createWorkspaces(db, audit, now);
    const jobs = createJobs(workspaces, audit, now);
    const intake = createIntake(
      workspaces,
      createCandidates(workspaces, now),
      jobs,
      displayNamesInWorkspace,
      audit,
      now,
    );
    return await work(intake);
  } finally {
    await db.$client.end();
  }
}

/** A link for Ayesha's job, as the tool issues it; `minutesAgo` back-dates it. */
const issue = (minutesAgo = 0) =>
  withIntake(async (intake) => {
    const db = createDb(databaseUrl, { max: 1 });
    try {
      const workspaces = createWorkspaces(db, createAudit(db));
      return await workspaces.withWorkspace({ userId: ayesha.creatorUserId }, ayesha.workspaceId, async (ctx) => {
        const { token } = await intake.issueUploadLink(ctx, jobId);
        return `/app/upload/${token}`;
      });
    } finally {
      await db.$client.end();
    }
  }, minutesAgo);

test.beforeAll(async () => {
  ayesha = await approvedWorkspace(AYESHA, `Upload ${stamp}`);
  await approvedWorkspace(ZAID, `Zaid ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    jobId = await workspaces.withWorkspace({ userId: ayesha.creatorUserId }, ayesha.workspaceId, async (ctx) => {
      const job = await createJobs(workspaces, audit).createJob(ctx, {
        title: 'Platform Engineer',
        jobType: 'software_engineering',
        description: 'Platform Engineer, synthetic e2e job for the CV upload link.',
        synthetic: true,
      });
      return job.id;
    });
  } finally {
    await db.$client.end();
  }
});

test('Scenario: No session goes through sign-in first, and returns to the upload page with the link unused', async ({
  page,
}) => {
  const path = await issue();
  await page.goto(path);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await signIn(page, { email: AYESHA });
  await expect(page).toHaveURL(path);
  await expect(page.getByRole('heading', { name: 'Add CVs to Platform Engineer' })).toBeVisible();
  // Opening it used nothing: it opens again.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Add CVs to Platform Engineer' })).toBeVisible();
});

const refused = [
  ['a 12 MB PDF', { name: 'cv-sample.pdf', mimeType: 'application/pdf', buffer: Buffer.alloc(12 * 1024 * 1024) }],
  ['a .zip file', { name: 'cv-sample.zip', mimeType: 'application/zip', buffer: Buffer.alloc(2048) }],
] as const;

for (const [file, payload] of refused) {
  test(`Scenario Outline: A file outside the limits is refused: ${file}`, async ({ page }) => {
    const path = await issue();
    await signIn(page, { email: AYESHA });
    await page.goto(path);
    await page.getByRole('button', { name: 'Add CVs' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add CVs' });
    const chooser = page.waitForEvent('filechooser');
    await dialog.getByRole('button', { name: 'Choose CV files' }).click();
    await (await chooser).setFiles({ ...payload, buffer: Buffer.from(payload.buffer) });
    await expect(
      dialog.getByRole('listitem').filter({ hasText: `${payload.name} · not added: PDF or Word, up to 10 MB.` }),
    ).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add CVs' })).toBeDisabled();
    // The URL carries the opaque token only, never a file name or the job's title.
    expect(page.url()).not.toMatch(/cv-sample|Platform/);
  });
}

test.describe('Scenario Outline: The link works once, for its user, for 30 minutes', () => {
  test('after a batch was confirmed with it', async ({ page }) => {
    const path = await issue();
    const token = path.split('/').at(-1) ?? '';
    // The batch's transaction uses the link (addApplicantsByLink); here it is used directly.
    await withIntake(async (intake) => {
      const db = createDb(databaseUrl, { max: 1 });
      try {
        await createWorkspaces(db, createAudit(db)).withWorkspace(
          { userId: ayesha.creatorUserId },
          ayesha.workspaceId,
          (ctx) => intake.useUploadLink(ctx, token),
        );
      } finally {
        await db.$client.end();
      }
    });
    await signIn(page, { email: AYESHA });
    await page.goto(path);
    await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add CVs' })).toHaveCount(0);
  });

  test('31 minutes after it was issued', async ({ page }) => {
    const path = await issue(31);
    await signIn(page, { email: AYESHA });
    await page.goto(path);
    await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
  });

  test('Zaid Recruiter, signed in, within 30 minutes', async ({ page }) => {
    const path = await issue();
    await signIn(page, { email: ZAID });
    await page.goto(path);
    await expect(page.getByRole('alert').filter({ hasText: UNAVAILABLE })).toBeVisible();
    // Nothing on the page says whose link or which job it was.
    await expect(page.getByText('Platform Engineer')).toHaveCount(0);
  });
});

for (const theme of themes) {
  test(`Scenario: The upload page is accessible (${theme}): axe clean, and "Choose files" works from the keyboard`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const path = await issue();
    await signIn(page, { email: AYESHA });
    await page.goto(path);
    await expect(page).toHaveTitle('Add CVs · Credalent');
    await expectAccessible(page);
    const open = page.getByRole('button', { name: 'Add CVs' });
    await open.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add CVs' });
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole('checkbox', {
        name: 'I am responsible for having the right to process these CVs for Platform Engineer.',
      }),
    ).toBeVisible();
    const choose = dialog.getByRole('button', { name: 'Choose CV files' });
    await choose.focus();
    const chooser = page.waitForEvent('filechooser');
    await page.keyboard.press('Enter');
    await chooser;
    await expectAccessible(page);
  });
}
