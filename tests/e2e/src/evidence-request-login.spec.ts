import { createHash, randomBytes } from 'node:crypto';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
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

// AIV-P1-187, J2: Maria Santos's CV links the GitHub profile maria-credalent-example, whose qa-suite has all 8 commits
// hers but is capped at Medium for want of a login. The recruiter asks her to confirm it; she does on the upload page.
// Owner decision (4 Dec 2026): what she confirms is her own claim, shown as candidate-confirmed, and the cap stays.
// A workspace of its own. The repository read is written as the worker would measure it (repository-read.test.ts
// proves the worker); the link's token is set here, since the email that carries it is not delivered in e2e. Serial.
test.describe.configure({ mode: 'serial' });

const MARIA = 'Maria Santos';
let creator: string;
let workspaceId: string;
let jobId: string;
let personId: string;
let sourceId: string;
const token = randomBytes(32).toString('base64url');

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
  creator = `ap+login-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Login ${stamp}`);
  workspaceId = made.workspaceId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'QA Automation Engineer',
        jobType: 'qa_test_automation',
        description: 'QA Automation Engineer, synthetic e2e job for the GitHub login request.',
        synthetic: true,
      });
      jobId = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable test suites.',
        competencies: [competency('Test automation', 60), competency('Performance testing', 40)],
      });
      await jobs.approveRubric(ctx, saved.id, saved.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      ({ personId } = await receiveConfirmed(intake, ctx, {
        jobId: job.id,
        person: {
          displayName: MARIA,
          identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
          synthetic: true,
        },
        source: 'linkedin',
        fileIds: [crypto.randomUUID()],
      }));
      await ctx.tx.execute(
        sql`update candidates.person set emails = array['maria.santos@example.com'] where id = ${personId}`,
      );
      ({ sourceId } = await evidence.requestRepositoryRead(ctx, {
        candidateId: personId,
        url: 'https://github.com/maria-credalent-example/qa-suite',
        githubLogin: null,
        emails: ['maria.santos@example.com'],
        synthetic: true,
        via: 'cv_profile',
      }));
      await ctx.tx.execute(sql`update evidence.repository_read set status = 'read', total_commits = 8,
        authored_commits = 8, generated_only_commits = 0, generated_checked = 8, commits_truncated = false
        where source_id = ${sourceId}`);
      await assessment.assessCandidate(ctx, {
        candidateId: personId,
        jobId: job.id,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
      });
    });
  } finally {
    await db.$client.end();
  }
});

/** Maria's request as stored: status, the login she confirmed, the source it asks about, and the read's own login. */
const stored = async () => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ id: string; status: string; login: string | null; source: string | null; readLogin: string | null }>(
        sql`select r.id, r.status, r.confirmed_login as login, r.login_source_id as source,
          (select github_login from evidence.repository_read where source_id = r.login_source_id) as "readLogin"
          from evidence.request r where r.candidate_id = ${personId} and r.status <> 'closed'`,
      ),
    );
    return row;
  } finally {
    await db.$client.end();
  }
};

async function signedIn(page: Page, theme: 'light' | 'dark', path: string) {
  await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
  await signIn(page, { email: creator });
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

test('Scenario: The ask is previewed, and nothing is sent until the person sends it (keyboard, axe)', async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signedIn(page, 'light', `/app/candidates/${personId}?job=${jobId}`);
  await expect(page.getByRole('heading', { level: 1, name: MARIA })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Request evidence' }).focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: `Preview: evidence request to ${MARIA}` });
  await expect(preview.getByRole('listitem').filter({ hasText: 'Confirm the GitHub login on your CV' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(preview.getByRole('textbox', { name: 'Message' })).toHaveValue(/confirm the GitHub login your CV lists/);
  await expectAccessible(page);
  expect(await stored()).toMatchObject({ status: 'draft', source: sourceId, login: null });
  const send = preview.getByRole('button', { name: 'Send request' });
  await send.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Evidence request sent' })).toBeVisible();
  expect(await stored()).toMatchObject({ status: 'sent', login: null });
  // The link's token as the email would carry it, so this test can open the page (only its hash is stored).
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const id = (await stored())?.id ?? '';
    const hash = createHash('sha256').update(token).digest('hex');
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(sql`update evidence.portal_token set token_hash = ${hash} where request_id = ${id}`),
    );
  } finally {
    await db.$client.end();
  }
});

for (const theme of themes)
  test(`Scenario: The upload page asks for the login, and refuses what GitHub would (${theme}, axe)`, async ({
    page,
  }) => {
    await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
    await page.goto(`/r/${token}`);
    const field = page.getByRole('textbox', { name: 'GitHub login' });
    await expect(page.getByRole('heading', { level: 2, name: '1. Your GitHub login' })).toBeVisible();
    await field.focus();
    await page.keyboard.type('-maria');
    await page.getByRole('button', { name: 'Send to the hiring team' }).focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('Enter a GitHub login: letters, numbers and single hyphens, up to 39 characters.'),
    ).toBeVisible();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expectAccessible(page);
    expect(await stored()).toMatchObject({ login: null });
  });

test('Scenario: The login she confirms is recorded as hers, and the authorship cap stays (keyboard)', async ({
  page,
}) => {
  await page.goto(`/r/${token}`);
  const field = page.getByRole('textbox', { name: 'GitHub login' });
  await field.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('Maria-Credalent-Example');
  await page.getByRole('button', { name: 'Send to the hiring team' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Thank you, Maria.' })).toBeVisible();
  // Kept lower-cased, on the request only: the repository read keeps no supplied login, so its cap is unchanged.
  expect(await stored()).toMatchObject({ status: 'answered', login: 'maria-credalent-example', readLogin: null });
  // The login never reaches the page's URL.
  expect(page.url()).not.toContain('maria-credalent-example');

  await signedIn(page, 'light', `/app/candidates/${personId}?job=${jobId}`);
  await expect(page.getByRole('heading', { level: 1, name: MARIA })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Candidate-confirmed', { exact: true })).toBeVisible();
  await expect(
    page.getByText(
      'The candidate confirmed the GitHub login maria-credalent-example. It is their own claim: the repository stays capped at Medium until a second source confirms it.',
    ),
  ).toBeVisible();
  await expectAccessible(page);
});
