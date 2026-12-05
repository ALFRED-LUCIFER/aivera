import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P2-025 to 027 and AIV-P2-032, the J4 steps "read the North Star before any hire" and "record the hire and see
// Observed": a workspace of its own with one approved job, three assessed candidates in a decided pack (Sara advanced)
// and a competency nobody's real work backs. The worker does not run here: the hire's insights row and the 11 held
// interviews are written as its consumers write them (tests/integration proves the consumers). Serial: the baseline and
// the hire change what later tests read.
test.describe.configure({ mode: 'serial' });

const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
let recruiter: string;
let owner: string;
let workspaceId: string;
let jobId: string;
let packPath: string;
let waitingPackPath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `alex+value-${stamp}@example.com`;
  owner = `hassan+value-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `Value ${stamp}`);
  workspaceId = made.workspaceId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const ownerId = await syntheticUser(db, owner);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values
          (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for the value dashboard.',
        synthetic: true,
        hiringOwnerUserId: ownerId,
      });
      jobId = job.id;
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: job.id });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          {
            name: 'Python service engineering',
            evidenceExpected: 'Evidence of python service engineering',
            weightPercent: 90,
            levelNeeded: 3,
            type: 'mandatory',
            origin: 'from_description',
          },
          {
            name: 'Arabic and bilingual NLP',
            evidenceExpected: 'Evidence of Arabic NLP work',
            weightPercent: 10,
            levelNeeded: 2,
            type: 'desirable',
            origin: 'from_description',
          },
        ],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, made.workspaceId, job.id);
      const [python, nlp] = rubric?.competencies ?? [];
      if (!python || !nlp) throw new Error('The rubric was not approved.');
      const members: { candidateId: string }[] = [];
      for (const [i, name] of NAMES.entries()) {
        const { personId } = await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName: name,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        await evidence.recordEvidence(ctx, {
          candidateId: personId,
          source: {
            kind: 'repository',
            label: 'rag-service',
            url: 'https://code.credalent.example/candidate/rag-service',
            blobFileId: null,
            capturedAt: new Date('2026-11-10T08:00:00.000Z'),
            checkedAt: new Date('2026-11-12T08:00:00.000Z'),
            checkMethod: 'Commit history',
          },
          items: [
            {
              excerpt: 'authored 301 of 340 commits',
              excerptSpan: null,
              provenance: 'corroborated',
              strength: 'strong',
              limit: 'Shows the code, not its use.',
              competencies: [{ jobId: job.id, competencyId: python.id, level: 4 }],
            },
          ],
          synthetic: true,
        });
        // A CV claim on the NLP competency: a claim counts zero, so the competency stays thin and can be asked about.
        await evidence.recordEvidence(ctx, {
          candidateId: personId,
          source: {
            kind: 'cv',
            label: 'CV',
            url: null,
            blobFileId: crypto.randomUUID(),
            capturedAt: new Date('2026-11-10T08:00:00.000Z'),
            checkedAt: null,
            checkMethod: null,
          },
          items: [
            {
              excerpt: 'Built an Arabic dialect classifier',
              excerptSpan: null,
              provenance: 'claim',
              strength: 'supporting',
              limit: 'A claim on the CV, not inspected work.',
              competencies: [{ jobId: job.id, competencyId: nlp.id, level: 3 }],
            },
          ],
          synthetic: true,
        });
        await assessment.assessCandidate(ctx, {
          candidateId: personId,
          jobId: job.id,
          rubric: { versionId: rubric?.id ?? '', competencies: rubric?.competencies ?? [] },
          evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
        });
        members.push({ candidateId: personId });
      }
      const { packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members,
      });
      packPath = `/app/jobs/${job.id}/packs/${packId}`;
      // A second pack nobody decides: the one decision pack that is waiting (AIV-P2-026).
      const waiting = await decisions.createPack(ctx, {
        reason: 'A shortlist still waiting for the hiring owner',
        jobId: job.id,
        name: 'Round 3 shortlist',
        members: members.slice(0, 1),
      });
      waitingPackPath = `/app/jobs/${job.id}/packs/${waiting.packId}`;
    });
    // The recruiter records the decisions (AIV-P1-217): Sara advances, the others are held.
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      const pack = await decisions.getPack(ctx, packPath.split('/').at(-1) ?? '');
      if (!pack) throw new Error('No pack');
      await decisions.recordDecisions(ctx, {
        packId: pack.id,
        decisions: pack.members.map((m, i) => ({
          candidateId: m.candidateId,
          decision: i === 0 ? ('advance' as const) : ('hold' as const),
          note: 'Round 2 shortlist decided.',
        })),
      });
    });
  } finally {
    await db.$client.end();
  }
});

/** Counts in this spec's workspace. */
async function stored(query: ReturnType<typeof sql>) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => Number((await tx.execute<{ n: number }>(query))[0]?.n));
  } finally {
    await db.$client.end();
  }
}

async function openValue(page: Page) {
  await signIn(page, { email: recruiter });
  await page.goto('/app/value');
  await expect(page.getByRole('heading', { level: 1, name: 'Value dashboard' })).toBeVisible();
}
const northStar = (page: Page) => page.getByRole('region', { name: /Interviews per completed hire/ });

test('J4 "read the North Star before any hire": not yet available, every value with its basis, the supporting metrics and the thin evidence', async ({
  page,
}) => {
  await openValue(page);
  await expect(
    page.getByText(/^1 active job, 1 scoring guide approved, no completed hires yet\. As of /),
  ).toBeVisible();
  await expect(page.getByText('How values are labelled')).toBeVisible();
  await expect(
    northStar(page).getByText(
      'No hire has completed, so there is no actual figure. It appears when the first hire closes.',
    ),
  ).toBeVisible();
  await expect(northStar(page)).toContainText('~18');
  await expect(northStar(page)).toContainText('12.6');
  await expect(northStar(page)).toContainText('n/a');
  const table = page.getByRole('table', { name: 'Supporting metrics' });
  await expect(table.getByRole('row', { name: /^Hiring owner hours per hire/ })).toContainText('Not yet available');
  await expect(table.getByRole('row', { name: /^Hiring owner hours per hire/ })).toContainText('Baseline: about 24 h');
  const thin = page.getByRole('region', { name: 'Where evidence is thin' });
  await expect(thin.getByRole('listitem').filter({ hasText: 'Arabic and bilingual NLP' })).toContainText(
    'Senior AI Engineer · weight 10%0 of 3 backed',
  );
  await expect(thin.getByText('Python service engineering')).toHaveCount(0);
  const jobs = page.getByRole('region', { name: 'Active jobs' });
  await expect(jobs.getByRole('link', { name: 'Senior AI Engineer' })).toBeVisible();
});

// AIV-P2-026 "Next step opens the right place". The demo seed's figures (the Senior AI Engineer's waiting pack among
// them) are asserted over the seeded workspace in tests/integration/src/seed.test.ts: the seed's recruiter shares
// ap@example.com with this suite's own seed, so it cannot run here.
test('Scenario: Next step opens the right place: "1 decision pack is waiting" opens that pack', async ({ page }) => {
  await openValue(page);
  const table = page.getByRole('table', { name: 'Supporting metrics' });
  await table.getByRole('link', { name: '1 decision pack is waiting' }).click();
  await expect(page).toHaveURL(waitingPackPath);
  await expect(page.getByText('Round 3 shortlist').first()).toBeVisible();
  await expect(page.getByText('Senior AI Engineer').first()).toBeVisible();
});

test('Scenario: Drafting an evidence request sends nothing', async ({ page }) => {
  await openValue(page);
  const draft = page.getByRole('button', {
    name: 'Draft evidence request for Arabic and bilingual NLP, Senior AI Engineer',
  });
  await expect(async () => {
    await draft.click({ timeout: 1000 });
    await expect(page.getByText('Not sent yet')).toBeVisible({ timeout: 2000 });
  }).toPass();
  expect(await stored(sql`select count(*)::int as n from notifications.message`)).toBe(0);
  expect(await stored(sql`select count(*)::int as n from notifications.outbox`)).toBe(0);
});

test('Scenarios: Invalid baseline, then adding our own baseline, by keyboard', async ({ page }) => {
  await openValue(page);
  const dialog = page.getByRole('dialog', { name: 'Add your baseline' });
  await expect(async () => {
    await page.getByRole('button', { name: 'Add your baseline' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await dialog.getByRole('textbox', { name: 'Interviews per completed hire' }).fill('0');
  await page.keyboard.press('Enter');
  await expect(dialog.getByText('Enter a number above 0.')).toBeVisible();
  await expect(dialog.getByText('Say where the figure comes from.')).toBeVisible();
  expect(await stored(sql`select count(*)::int as n from insights.workspace_baseline`)).toBe(0);
  await dialog.getByRole('textbox', { name: 'Interviews per completed hire' }).fill('16');
  await dialog.getByRole('textbox', { name: 'Where it comes from' }).fill('Last 6 hires, 2025');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(northStar(page).getByText('Your baseline')).toBeVisible();
  await expect(northStar(page)).toContainText('11.2');
  expect(await stored(sql`select count(*)::int as n from audit.entry where action = 'insights.baseline_changed'`)).toBe(
    1,
  );
});

// The screen check is in value/layout.tsx, above loading.tsx, so the status is still 404.
// SAFETY: mutation check: removed requireScreen from value/layout.tsx (page.tsx kept its own) -> this test failed (200)
test('a hiring owner, who has no value dashboard, gets a 404 status', async ({ page }) => {
  await signIn(page, { email: owner });
  expect((await page.goto('/app/value'))?.status()).toBe(404);
});

for (const theme of themes) {
  test(`axe passes on the "Record the hire" preview and its reason error (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await signIn(page, { email: recruiter });
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await page.goto(packPath);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const preview = page.getByRole('region', { name: 'Preview: record Sara Al Qahtani as hired' });
    await expect(async () => {
      await page.getByRole('button', { name: 'Record hire for Sara Al Qahtani' }).click({ timeout: 1000 });
      await expect(preview).toBeVisible({ timeout: 500 });
    }).toPass();
    await expectAccessible(page);
    // The reason starts from an editable default (AIV-P1-290); cleared, the error shows.
    await preview.getByRole('textbox', { name: 'Reason, recorded in the audit trail with the hire' }).fill('');
    await preview.getByRole('button', { name: 'Record hire' }).click();
    await expect(page.getByText('Give a reason for this hire')).toBeVisible();
    await expectAccessible(page);
  });
}

test('J4 "record the hire and see Observed": the recruiter records Sara hired; with 11 interviews held it reads 11, Observed', async ({
  page,
}) => {
  await signIn(page, { email: recruiter });
  await page.goto(packPath);
  const open = page.getByRole('button', { name: 'Record hire for Sara Al Qahtani' });
  await expect(page.getByRole('button', { name: 'Record hire for Arjun Menon' })).toHaveCount(0);
  const preview = page.getByRole('region', { name: 'Preview: record Sara Al Qahtani as hired' });
  await expect(async () => {
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(preview).toBeVisible({ timeout: 500 });
  }).toPass();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Offer accepted after Round 2.');
  await preview.getByRole('button', { name: 'Record hire' }).click();
  await expect(page.getByText(/^Sara Al Qahtani: hired\. Recorded by /)).toBeVisible();
  // AIV-P1-290: with the hire recorded, the close confirm's default reason says so. Escape: nothing is closed.
  await page.getByRole('button', { name: 'Close job' }).click();
  const close = page.getByRole('dialog', { name: 'Close this job' });
  await expect(close.getByLabel('Why is the job closing?', { exact: false })).toHaveValue(
    'Closed Senior AI Engineer after the hire',
  );
  await page.keyboard.press('Escape');
  await expect(close).toBeHidden();
  expect(await stored(sql`select count(*)::int as n from audit.entry where action = 'hire.recorded'`)).toBe(1);
  expect(await stored(sql`select count(*)::int as n from notifications.message`)).toBe(0);

  // The worker's insights consumers: the hire (HireCompleted.v1) and 11 interviews held on the job.
  const db = createDb(databaseUrl, { max: 1 });
  try {
    await withWorkspace(db, workspaceId, async (tx) => {
      await tx.execute(sql`insert into insights.hire (workspace_id, application_id, job_id, completed_at)
        values (${workspaceId}, gen_random_uuid(), ${jobId}, now())`);
      await tx.execute(sql`insert into insights.interview (workspace_id, interview_id, job_id, completed_at)
        select ${workspaceId}, gen_random_uuid(), ${jobId}, now() from generate_series(1, 11)`);
    });
  } finally {
    await db.$client.end();
  }
  await page.context().clearCookies();
  await openValue(page);
  await expect(northStar(page).getByText('1 hire, small sample')).toBeVisible();
  await expect(northStar(page)).toContainText('11');
  await expect(page.getByText(/^1 active job, 1 scoring guide approved, 1 completed hire\. As of /)).toBeVisible();
});

for (const theme of themes) {
  test(`axe passes on the value dashboard and its baseline dialog (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openValue(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('table', { name: 'Supporting metrics' })).toBeVisible();
    await expectAccessible(page);
    const dialog = page.getByRole('dialog', { name: 'Add your baseline' });
    await expect(async () => {
      await page.getByRole('button', { name: 'Add your baseline' }).click({ timeout: 1000 });
      await expect(dialog).toBeVisible({ timeout: 500 });
    }).toPass();
    await dialog.getByRole('button', { name: 'Save baseline' }).click();
    await expect(dialog.getByText('Enter a number above 0.')).toBeVisible();
    await expectAccessible(page);
  });
}
