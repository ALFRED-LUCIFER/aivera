import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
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
import { expectAccessible, primaryButtons, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// J4 "recruiter opens My desk" (AIV-P2-016 to AIV-P2-018). A workspace of its own, whose creator is its admin: a Senior
// AI Engineer collecting evidence, shortlist due in 2 days, with Omar Al Suwaidi's request sent and reminded twice (the
// follow-up worker's state is hand-written, as tests/e2e/seed.ts does); a Senior Product Designer whose scoring guide is
// a draft. The rules and every scenario's exact figures are in unit tests (modules/insights desk.test.ts,
// apps/web features/desk); the jobs facts on PostgreSQL in tests/integration desk.test.ts. Serial: the last test sets
// the monthly target.
test.describe.configure({ mode: 'serial' });

let creator: string;
let workspaceId: string;
let aiJob: string;
let requestId: string;

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

/** `YYYY-MM-DD` in Dubai, `days` from today. */
const dubaiDay = (days: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Dubai' }).format(new Date(Date.now() + days * 86_400_000));

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `ap+desk-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Desk ${stamp}`);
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
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for My desk.',
        synthetic: true,
      });
      aiJob = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [competency('Python service engineering', 60), competency('Cost and reliability', 40)],
      });
      await jobs.approveRubric(ctx, saved.id, saved.revision);
      await jobs.changeStage(ctx, job.id, 'collecting_evidence');
      await jobs.updateJobDetails(ctx, job.id, {
        title: job.title,
        description: job.description,
        location: null,
        nextDeadline: { on: dubaiDay(2), kind: 'shortlist' },
      });
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const { personId } = await receiveConfirmed(intake, ctx, {
        jobId: job.id,
        person: {
          displayName: 'Omar Al Suwaidi',
          identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
          synthetic: true,
        },
        source: 'linkedin',
        fileIds: [crypto.randomUUID()],
      });
      // A claim to ask about: a request is drafted from the candidate's claims.
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'cv',
          label: 'CV',
          url: null,
          blobFileId: null,
          capturedAt: new Date('2026-11-10T08:00:00.000Z'),
          checkedAt: null,
          checkMethod: null,
        },
        items: [
          {
            excerpt: 'cut inference cost by 40%',
            excerptSpan: 'page 1',
            provenance: 'claim',
            strength: 'supporting',
            limit: 'Synthetic limit statement.',
            competencies: [{ jobId: job.id, competencyId: rubric.competencies[1]?.id ?? '', level: 4 }],
          },
        ],
        synthetic: true,
      });
      await assessment.assessCandidate(ctx, {
        candidateId: personId,
        jobId: job.id,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
      });
      // A ready shortlist of one: "Decide the shortlist" waits on the recruiter.
      await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members: [{ candidateId: personId }],
      });
      const draft = await evidence.createDraftRequest(ctx, { candidateId: personId, jobId: job.id });
      requestId = draft.id;
      await ctx.tx.execute(sql`update evidence.request set status = 'quiet', follow_ups_sent = 2,
          sent_at = now() - interval '8 days', message = 'Synthetic evidence request.' where id = ${draft.id}`);

      const designer = await jobs.createJob(ctx, {
        title: 'Senior Product Designer',
        jobType: 'product_design',
        description: 'Senior Product Designer, synthetic e2e job for My desk.',
        synthetic: true,
      });
      await jobs.saveRubric(ctx, designer.id, {
        successStatement: 'Ships clear designs.',
        competencies: [competency('Interaction design', 60), competency('Research', 40)],
      });
    });
  } finally {
    await db.$client.end();
  }
});

/** Omar's request and the emails it has queued. */
const omarsRequest = async () => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ status: string; emails: number }>(sql`select r.status,
        (select count(*)::int from notifications.message m where m.caused_by::text = r.id::text) as emails
        from evidence.request r where r.id = ${requestId}`),
    );
    return row;
  } finally {
    await db.$client.end();
  }
};

async function openDesk(page: Page, theme: 'light' | 'dark') {
  await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
  await signIn(page, { email: creator });
  await page.goto('/app');
  await expect(page.getByRole('heading', { level: 1, name: 'My desk' })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

const card = (page: Page, name: string) =>
  page.locator('div.rounded-card').filter({ has: page.getByRole('heading', { level: 2, name, exact: true }) });

for (const theme of themes)
  test(`Scenario: The recruiter opens My desk: summary, target, queues and jobs by pace (${theme}, axe)`, async ({
    page,
  }) => {
    await openDesk(page, theme);
    await expect(
      page.getByText(/^\w+day \d{1,2} \w+\. 2 jobs in play, \d+ things? waiting on you, 1 waiting on others\.$/),
    ).toBeVisible();
    // No target yet: no figure, and the admin is pointed to Settings.
    await expect(card(page, 'Monthly target').getByRole('link', { name: 'Set a monthly target' })).toBeVisible();
    await expect(card(page, 'Monthly target')).not.toContainText(/\d/);

    await expect(card(page, 'Waiting on you')).toContainText(
      'Approve the scoring guideSenior Product Designer. Assessment cannot start.',
    );
    const omar = card(page, 'Waiting on others').getByRole('listitem').filter({ hasText: 'Omar Al Suwaidi' });
    await expect(omar).toHaveText(
      'Evidence from Omar Al SuwaidiSenior AI Engineer. Reminded automatically twice.8 daysStep in',
    );

    const table = page.getByRole('table', { name: 'Jobs by pace' });
    const row = (job: string) => table.getByRole('row').filter({ hasText: job });
    await expect(row('Senior AI Engineer')).toContainText('Collecting evidence');
    await expect(row('Senior AI Engineer')).toContainText('Shortlist due');
    // One request still open with the shortlist 2 days away.
    await expect(row('Senior AI Engineer')).toContainText('At risk: 1 request open');
    await expect(row('Senior Product Designer')).toContainText('Not started');
    await expect(row('Senior Product Designer')).toContainText('Blocked: scoring guide not approved');
    // Scenario: Pace is never shown by colour alone.
    for (const label of ['At risk: 1 request open', 'Blocked: scoring guide not approved'])
      await expect(table.getByText(label).locator('svg')).toHaveCount(1);

    // Open jobs: "Open inbox" leads; "Add a job" stays beside it.
    await expect(primaryButtons(page)).toHaveText(['Open inbox']);
    await expectAccessible(page);
  });

test('Scenario: Stepping in opens the request and sends nothing (keyboard)', async ({ page }) => {
  // The profile page reads the ranking and the panel drafts through a server action: slow on a cold dev server.
  test.setTimeout(60_000);
  await openDesk(page, 'light');
  const stepIn = page.getByRole('link', { name: 'Step in: evidence for Senior AI Engineer' });
  for (let i = 0; i < 80 && !(await stepIn.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(stepIn).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/candidates/[0-9a-f-]+\\?job=${aiJob}&request=open$`));
  // The URL opens nothing: the button has focus, and the person's Enter opens the panel, which says the request is
  // already on its way: nothing is sent again.
  await expect(page.getByRole('button', { name: 'Request evidence' })).toBeFocused({ timeout: 30_000 });
  await expect(page.getByText('An evidence request to this candidate is already on its way')).toHaveCount(0);
  await page.keyboard.press('Enter');
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'An evidence request to this candidate is already on its way for this job.' }),
  ).toBeVisible({ timeout: 30_000 });
  expect(await omarsRequest()).toEqual({ status: 'quiet', emails: 0 });
});

test('Scenario: Open the pack from the desk (keyboard)', async ({ page }) => {
  test.setTimeout(60_000);
  await openDesk(page, 'light');
  await expect(card(page, 'Waiting on you')).toContainText(
    'Decide the shortlistSenior AI Engineer. Pack ready, 1 candidate.',
  );
  const open = page.getByRole('link', { name: 'Open pack: Senior AI Engineer' });
  for (let i = 0; i < 80 && !(await open.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  await expect(open).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/app/jobs/${aiJob}/packs/[0-9a-f-]+$`));
});

test('Scenario: Header actions go to the right place', async ({ page }) => {
  await openDesk(page, 'light');
  await page.getByRole('link', { name: 'Add a job' }).click();
  await expect(page).toHaveURL(/\/app\/jobs\/new$/);
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'My desk' })).toBeVisible();
  await page.getByRole('main').getByRole('link', { name: 'Open inbox' }).first().click();
  await expect(page).toHaveURL(/\/app\/inbox$/);
});

test('Scenario: The monthly target separates observed from projected', async ({ page }) => {
  await openDesk(page, 'dark');
  await page.getByRole('link', { name: 'Set a monthly target' }).click();
  await expect(page).toHaveURL(/\/app\/settings$/);
  await page.getByLabel('Monthly target: jobs closed').fill('15');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText(/^Settings saved\./)).toBeVisible();
  await page.goto('/app');
  const month = new Intl.DateTimeFormat('en-AE', { month: 'long', timeZone: 'Asia/Dubai' }).format(new Date());
  await expect(page.getByRole('heading', { level: 2, name: `${month} target: 15 jobs closed` })).toBeVisible();
  // Each figure shares its line with its value-basis marker.
  await expect(page.getByText('Observed', { exact: true }).locator('..')).toHaveText('0 closedObserved');
  await expect(page.getByText('Projection', { exact: true }).locator('..')).toHaveText('0 likely to closeProjection');
  await expect(page.getByText(/^(\d+ days? left in the month|Last day of the month)$/)).toBeVisible();
  // The row of boxes is a picture with a name, not hidden: its words say the same as the figures.
  await expect(page.getByRole('img', { name: '0 of 15 jobs closed, 0 projected to close this month' })).toBeVisible();
  await expectAccessible(page);
});
