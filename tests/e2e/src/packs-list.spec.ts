import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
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

// AIV-P1-219, J3: the Decision packs page lists every pack across jobs. Its own workspace: "Round 2 shortlist: Senior
// AI Engineer" prepared on 17 Nov 2026 and not shared, a pack shared with two clients, and a pack the workspace admin
// decided. The job scope of the read (a hiring owner's granted jobs, an interviewer refused, RLS) is proven on
// PostgreSQL in tests/integration/src/decisions.test.ts; the shared-status mapping in features/decision-pack's unit tests.

const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
const SHORTLIST = 'Round 2 shortlist: Senior AI Engineer';
let recruiter: string;
let interviewer: string;
let owner: string;
let emptyAdmin: string;
let shortlistPath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `ayesha+packs-${stamp}@example.com`;
  interviewer = `rami+packs-${stamp}@example.com`;
  owner = `hassan+packs-${stamp}@example.com`;
  emptyAdmin = `alex+packs-empty-${stamp}@example.com`;
  await approvedWorkspace(emptyAdmin, `Packs empty ${stamp}`);
  const made = await approvedWorkspace(recruiter, `Packs ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const interviewerId = await syntheticUser(db, interviewer);
    const ownerId = await syntheticUser(db, owner);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    let decidedPack = '';
    const members: { candidateId: string }[] = [];
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values
          (${made.workspaceId}, ${interviewerId}, 'interviewer', 'active'),
          (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for the Decision packs page.',
        synthetic: true,
        hiringOwnerUserId: ownerId,
      });
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: job.id });
      await workspaces.grantJobAccess(ctx, { userId: interviewerId, jobId: job.id });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          {
            name: 'Python service engineering',
            evidenceExpected: 'Evidence of python service engineering',
            weightPercent: 100,
            levelNeeded: 3,
            type: 'mandatory',
            origin: 'from_description',
          },
        ],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, made.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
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
              competencies: [{ jobId: job.id, competencyId: rubric.competencies[0]?.id ?? '', level: 4 }],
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
        members.push({ candidateId: personId });
      }
      const reason = 'Shortlist for the hiring decision';
      // Prepared on 17 Nov 2026, the date the row shows.
      const onTheDay = createDecisions(workspaces, jobs, assessment, audit, () => new Date('2026-11-17T08:00:00.000Z'));
      const { packId } = await onTheDay.createPack(ctx, { reason, jobId: job.id, name: SHORTLIST, members });
      shortlistPath = `/app/jobs/${job.id}/packs/${packId}`;
      const shared = await decisions.createPack(ctx, { reason, jobId: job.id, name: 'Client shortlist', members });
      for (const client of ['CPO, Payments', 'CTO, Payments'])
        await decisions.sharePack(ctx, {
          packId: shared.packId,
          recipients: [{ name: client, email: 'client.payments@example.com', view: { members: members.slice(0, 1) } }],
        });
      decidedPack = (await decisions.createPack(ctx, { reason, jobId: job.id, name: 'Round 1 shortlist', members }))
        .packId;
    });
    // Only an admin or recruiter records decisions (AIV-P1-217).
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, (ctx) =>
      decisions.recordDecisions(ctx, {
        packId: decidedPack,
        decisions: members.map(({ candidateId }) => ({ candidateId, decision: 'advance', note: 'Strong evidence.' })),
      }),
    );
  } finally {
    await db.$client.end();
  }
});

const table = (page: Page) => page.getByRole('table', { name: 'Decision packs in this workspace' });
const row = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });

async function openPacks(page: Page, email: string) {
  await signIn(page, { email });
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Decision packs' }).click();
  await expect(page).toHaveURL(/\/app\/packs$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Decision packs' })).toBeVisible();
}

test('Scenario: Every pack in the workspace, newest first, each opening its page', async ({ page }) => {
  await openPacks(page, recruiter);
  await expect(table(page).getByRole('columnheader')).toHaveText([
    'Job',
    'Pack',
    'Candidates',
    'Prepared',
    'Shared',
    'Decision',
  ]);
  // Newest first: the 17 Nov pack, prepared before the others, is last.
  await expect(table(page).getByRole('row')).toHaveCount(4);
  await expect(table(page).getByRole('row').last()).toContainText(SHORTLIST);
  await expect(row(page, SHORTLIST).getByRole('cell')).toHaveText([
    'Senior AI Engineer',
    SHORTLIST,
    '3 candidates',
    '17 Nov 2026',
    'Not shared yet',
    'Waiting for decisions',
  ]);
  await expect(row(page, 'Client shortlist').getByRole('cell').nth(4)).toHaveText('Shared with 2');
  await expect(row(page, 'Round 1 shortlist').getByRole('cell').nth(5)).toHaveText('Decided');
  // Each Shared and Decision word has its icon beside it.
  await expect(row(page, SHORTLIST).getByRole('cell').nth(4).locator('svg')).toHaveCount(1);
  await expect(row(page, SHORTLIST).getByRole('cell').nth(5).locator('svg')).toHaveCount(1);
  await expect(row(page, 'Client shortlist').getByRole('cell').nth(4).locator('svg')).toHaveCount(1);
  // No candidate personal data leaves the server, and the address carries no query string.
  for (const name of NAMES) await expect(page.getByRole('main')).not.toContainText(name);
  expect(new URL(page.url()).search).toBe('');

  await row(page, SHORTLIST).getByRole('link', { name: SHORTLIST }).click();
  await expect(page).toHaveURL(new RegExp(`${shortlistPath}$`));
  await expect(page.getByRole('heading', { level: 2, name: SHORTLIST })).toBeVisible();
});

test("Scenario: Accessible: every row's pack link is reachable by keyboard with a visible focus ring", async ({
  page,
}) => {
  await openPacks(page, recruiter);
  const links = table(page).getByRole('link');
  await expect(links).toHaveCount(3);
  // Tab through the page to the first row's link, then on from row to row.
  for (let i = 0; i < 80 && !(await links.first().evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press('Tab');
  for (let i = 0; i < 3; i++) {
    const link = links.nth(i);
    await expect(link).toBeFocused();
    expect(await link.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('none');
    await page.keyboard.press('Tab');
  }
});

for (const theme of themes)
  test(`Scenario: Accessible in both themes (${theme}, axe)`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPacks(page, recruiter);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(row(page, SHORTLIST)).toBeVisible();
    await expectAccessible(page);
  });

test('Scenario: Empty workspace: how to make a pack, and a way to the jobs', async ({ page }) => {
  await openPacks(page, emptyAdmin);
  await expect(
    page.getByText(
      'No decision packs yet. In a job’s ranking, tick the candidates to decide on, then choose “Add to decision pack”.',
    ),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Go to jobs' }).click();
  await expect(page).toHaveURL(/\/app\/jobs$/);
});

for (const [who, email] of [
  ['an interviewer', () => interviewer],
  ['a hiring owner', () => owner],
] as const)
  test(`Scenario: Roles that cannot open the section: ${who} gets a 404 and no sidebar link`, async ({ page }) => {
    await signIn(page, { email: email() });
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^My desk/ }),
    ).toBeVisible();
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Decision packs' }),
    ).toHaveCount(0);
    expect((await page.goto('/app/packs'))?.status()).toBe(404);
    await expect(page.getByRole('heading', { level: 1, name: 'We could not find that page.' })).toBeVisible();
  });
