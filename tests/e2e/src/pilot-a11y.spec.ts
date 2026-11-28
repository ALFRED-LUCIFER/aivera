import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake, findApplication } from '@credalent/intake/composition';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { expectScreenAccessible, t } from './a11y.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { pickJobTypeAndTitle } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-165 §17 Scenario Outline "Accessible in both themes and widths": each screen of the pilot path at 1280 and
// 1440, in light and dark, axe clean, and Tab reaching every link and button with a visible focus indicator. One test
// per screen; the widths and themes switch in place (a11y.ts). Its own workspace, seeded through the contracts as
// ranking-bulk-scrolled.spec.ts seeds its own: Ayesha (admin, no hiring owner), a Senior AI Engineer job with an
// approved rubric, 24 applicants (Daniel Novak, Priya Nair and Maria Santos assessed), Daniel's Round 1 interview and
// a decision pack of Daniel and Priya.

let admin: string;
let jobId: string;
let daniel: string;
let interviewId: string;
let packId: string;

const competency = (name: string, weightPercent: number, levelNeeded: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded,
  type: 'mandatory',
  origin: 'from_description',
});
const ASSESSED = ['Daniel Novak', 'Priya Nair', 'Maria Santos'];
const OTHERS = Array.from({ length: 21 }, (_, i) => `Synthetic applicant ${String(i + 4).padStart(2, '0')}`);

test.beforeAll(async () => {
  const stamp = Date.now();
  admin = `ayesha+a11y-${stamp}@example.com`;
  const made = await approvedWorkspace(admin, `Accessible ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for the accessibility pass of the pilot path.',
        synthetic: true,
      });
      jobId = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          competency('Python service engineering', 55, 4),
          competency('Retrieval and evaluation', 20, 3),
          competency('Cost and reliability', 25, 3),
        ],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await approvedRubric(ctx.tx, made.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const idOf = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';
      const members: { candidateId: string }[] = [];
      for (const [i, name] of [...ASSESSED, ...OTHERS].entries()) {
        const { personId, applicationId } = await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName: name,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        if (i >= ASSESSED.length) continue;
        for (const [competencyName, level, kind] of [
          ['Python service engineering', 5 - i, 'repository'],
          ['Retrieval and evaluation', 4, 'cv'],
        ] as const)
          await evidence.recordEvidence(ctx, {
            candidateId: personId,
            source: {
              kind,
              label: kind === 'cv' ? 'CV' : 'rag-service',
              url: kind === 'cv' ? null : 'https://code.credalent.example/candidate/rag-service',
              blobFileId: null,
              capturedAt: new Date('2026-11-10T08:00:00.000Z'),
              checkedAt: kind === 'cv' ? null : new Date('2026-11-12T08:00:00.000Z'),
              checkMethod: kind === 'cv' ? null : 'Commit history',
            },
            items: [
              {
                excerpt: kind === 'cv' ? 'raised answer accuracy from 71% to 88%' : 'authored 301 of 340 commits',
                excerptSpan: null,
                provenance: kind === 'cv' ? 'claim' : 'corroborated',
                strength: kind === 'cv' ? 'supporting' : 'strong',
                limit: kind === 'cv' ? 'A claim until a second source supports it.' : 'Shows the code, not its use.',
                competencies: [{ jobId: job.id, competencyId: idOf(competencyName), level }],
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
        if (i === 0) {
          daniel = personId;
          ({ interviewId } = await interviews.createInterview(ctx, {
            applicationId,
            round: 'structured_screen',
            interviewerUserId: made.creatorUserId,
            competencyIds: [idOf('Retrieval and evaluation'), idOf('Cost and reliability')],
          }));
        }
        if (i < 2) members.push({ candidateId: personId });
      }
      ({ packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members,
      }));
    });
  } finally {
    await db.$client.end();
  }
});

/** Signs Ayesha in and opens `path`, waiting for its streamed title so axe never reads a page mid-navigation. */
async function open(page: Page, path: string) {
  await signIn(page, { email: admin });
  await page.waitForURL(/\/app/);
  await page.goto(path);
  await expect(page).toHaveTitle(/·/);
}
const ranking = () => `/app/jobs/${jobId}/candidates`;
const table = (page: Page) => page.getByRole('table', { name: t('ranking.caption') });

test('Sign in', async ({ page }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('button', { name: t('signIn.signIn'), exact: true })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Create workspace', async ({ page }) => {
  await signIn(page, { email: `nadia+a11y-${Date.now()}@example.com` });
  await expect(page.getByRole('heading', { level: 1, name: t('access.noWorkspaceTitle') })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Waiting for approval', async ({ page }) => {
  const email = `nadia+waiting-${Date.now()}@example.com`;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    await createWorkspaces(db, createAudit(db)).createWorkspace({
      name: `Waiting ${Date.now()}`,
      company: 'Waiting',
      hiringFocus: 'AI and LLM engineering',
      synthetic: true,
      needsApproval: true,
      creatorUserId: await syntheticUser(db, email),
    });
  } finally {
    await db.$client.end();
  }
  await signIn(page, { email });
  await expect(page.getByRole('heading', { level: 1, name: t('access.waitingTitle') })).toBeVisible();
  await expectScreenAccessible(page);
});

test('My desk', async ({ page }) => {
  await open(page, '/app');
  await expectScreenAccessible(page);
});

test('Add a job, then Job saved', async ({ page }) => {
  await open(page, '/app/jobs/new');
  await expectScreenAccessible(page);
  await pickJobTypeAndTitle(page, `Saved AI Engineer ${Date.now()}`);
  await page
    .getByLabel(t('jobNew.description'))
    .fill(
      'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
        'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
        'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
        'The assistant answers merchants in Arabic and English.',
    );
  await page.getByRole('button', { name: t('jobNew.submit') }).click();
  await expect(page.getByRole('table', { name: t('jobDraft.suggestionsCaption') })).toBeVisible();
  await expectScreenAccessible(page);
  await page.getByRole('button', { name: t('jobNew.save') }).click();
  await expect(page.getByRole('heading', { level: 1, name: t('jobNew.savedTitle') })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Job and rubric', async ({ page }) => {
  await open(page, `/app/jobs/${jobId}/rubric`);
  await expectScreenAccessible(page);
});

test('Jobs', async ({ page }) => {
  await open(page, '/app/jobs');
  await expectScreenAccessible(page);
});

test('Add CVs dialog', async ({ page }) => {
  await open(page, ranking());
  await expect(async () => {
    await page.getByRole('button', { name: t('addApplicants.open') }).click({ timeout: 1000 });
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 1000 });
  }).toPass();
  await expectScreenAccessible(page);
});

test('Ranked candidates', async ({ page }) => {
  await open(page, ranking());
  // The first seven, then "Show all 24".
  await expect(table(page).getByRole('checkbox', { name: t('ranking.bulk.selectAll', { count: 7 }) })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Compare', async ({ page }) => {
  await open(page, ranking());
  for (const name of ['Daniel Novak', 'Priya Nair'])
    await expect(() =>
      table(page)
        .getByRole('checkbox', { name: t('ranking.bulk.selectRow', { name }) })
        .check({ timeout: 1000 }),
    ).toPass();
  await page
    .getByRole('region', { name: t('ranking.bulk.label') })
    .getByRole('button', { name: t('ranking.bulk.compare.ready') })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: t('compare.title') })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Candidate evidence profile', async ({ page }) => {
  await open(page, `/app/candidates/${daniel}?job=${jobId}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Daniel Novak', exact: true })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Interviews', async ({ page }) => {
  await open(page, '/app/interviews');
  await expect(page.getByRole('table', { name: t('interviews.caption') })).toBeVisible();
  await expectScreenAccessible(page);
});

test('Interview scorecard', async ({ page }) => {
  await open(page, `/app/interviews/${interviewId}`);
  await expectScreenAccessible(page);
});

test('Decision pack', async ({ page }) => {
  await open(page, `/app/jobs/${jobId}/packs/${packId}`);
  await expectScreenAccessible(page);
});

test('Print hand-off view', async ({ page }) => {
  await open(page, `/app/jobs/${jobId}/packs/${packId}/preview`);
  await expectScreenAccessible(page);
});

// §17 Scenario: The sidebar runs the full page height.
test('Scenario: The sidebar runs the full page height on a long ranking at 1280 x 800', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, ranking());
  const all = ASSESSED.length + OTHERS.length;
  await expect(async () => {
    await page.getByRole('button', { name: t('ranking.showAll', { count: all }) }).click({ timeout: 1000 });
    await expect(table(page).getByRole('checkbox')).toHaveCount(all + 1, { timeout: 1000 });
  }).toPass();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const nav = page.getByRole('navigation', { name: t('shell.nav.label') });
  const box = await nav.boundingBox();
  expect(box?.y).toBe(0);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBe(800);
  await expect(page).toHaveScreenshot('pilot-sidebar-scrolled-1280.png');
});
