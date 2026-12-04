import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createEvidence, readEvidenceForJobAsSystem } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake, findApplication } from '@credalent/intake/composition';
import { createInterviews } from '@credalent/interviews/composition';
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
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-046, the J2 step on the evidence profile: "Interview history and score changes" and "Across your jobs", and
// the scorecard page's "Audit trail". A workspace of its own: Sara Haddad (synthetic) applies to Senior AI Engineer
// (assessed at 55, then a Round 1 rating "Clearly shown" on "Retrieval and evaluation" moves it to 67), Staff Backend
// Engineer (assessed lower) and Senior Product Designer (no approved rubric). A hiring owner is granted only Senior AI
// Engineer. The numbers are the formula's, not the ticket's illustrative 58 to 68 (owner decision, #404). Before the
// interview, two more repositories cite "Python service engineering" at the same level: two stored results that change
// nothing a person sees, shown as one line (AIV-P1-221).
let recruiter: string;
let owner: string;
let sara: string;
let saeId: string;
let interviewId: string;
const NOTE = 'Walked through the 200-question set she built';

const competency = (name: string, weightPercent: number, levelNeeded: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded,
  type: 'mandatory',
  origin: 'from_description',
});

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `alex+history-${stamp}@example.com`;
  owner = `hassan+history-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `History ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const ownerId = await syntheticUser(db, owner);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied, undefined, undefined, {
      evidenceForJob: readEvidenceForJobAsSystem,
      interviewOf: (ctx, id) => interviews.getInterview(ctx, id),
    });
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      const job = async (title: string, rubric: boolean) => {
        const created = await jobs.createJob(ctx, {
          title,
          jobType: 'ai_llm_engineering',
          description: `${title}, synthetic e2e job for the score history.`,
          synthetic: true,
        });
        if (rubric) {
          const saved = await jobs.saveRubric(ctx, created.id, {
            successStatement: 'Ships reliable AI features.',
            competencies: [
              competency('Python service engineering', 55, 4),
              competency('Retrieval and evaluation', 20, 3),
              competency('Cost and reliability', 25, 3),
            ],
          });
          const sent = await jobs.submitRubric(ctx, saved.id);
          await jobs.approveRubric(ctx, sent.id, sent.revision);
        }
        const { applicationId, personId } = await receiveConfirmed(intake, ctx, {
          jobId: created.id,
          person: {
            displayName: 'Sara Haddad',
            identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        sara ??= personId;
        if (personId !== sara) throw new Error('Sara was not recognised as one person across jobs.');
        return { id: created.id, applicationId };
      };
      const evidenceFor = async (jobId: string, items: [string, number, 'repository' | 'cv'][]) => {
        const rubric = await approvedRubric(ctx.tx, made.workspaceId, jobId);
        if (!rubric) throw new Error('The rubric was not approved.');
        const idOf = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';
        for (const [name, level, kind] of items)
          await evidence.recordEvidence(ctx, {
            candidateId: sara,
            source: {
              kind,
              label: kind === 'cv' ? 'CV' : 'rag-service',
              url: kind === 'cv' ? null : 'https://code.credalent.example/sara/rag-service',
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
                competencies: [{ jobId, competencyId: idOf(name), level }],
              },
            ],
            synthetic: true,
          });
        return assessment.assessCandidate(ctx, {
          candidateId: sara,
          jobId,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, sara, jobId),
        });
      };
      const sae = await job('Senior AI Engineer', true);
      saeId = sae.id;
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: sae.id });
      const backend = await job('Staff Backend Engineer', true);
      await job('Senior Product Designer', false);
      const first = await evidenceFor(sae.id, [
        ['Python service engineering', 5, 'repository'],
        ['Retrieval and evaluation', 4, 'cv'],
      ]);
      if (first.backedScore !== 55) throw new Error(`Expected a backed score of 55, got ${first.backedScore}.`);
      await evidenceFor(sae.id, [['Python service engineering', 5, 'repository']]);
      const snapshot = await evidenceFor(sae.id, [['Python service engineering', 5, 'repository']]);
      if (snapshot.id === first.id || snapshot.backedScore !== 55) throw new Error('Expected a new result at 55.');
      await evidenceFor(backend.id, [['Python service engineering', 3, 'repository']]);
      const retrieval =
        (await approvedRubric(ctx.tx, made.workspaceId, sae.id))?.competencies.find(
          (c) => c.name === 'Retrieval and evaluation',
        )?.id ?? '';
      ({ interviewId } = await interviews.createInterview(ctx, {
        applicationId: sae.applicationId,
        round: 1,
        interviewerUserId: made.creatorUserId,
        competencyIds: [retrieval],
      }));
      const input = {
        assessmentId: snapshot.id,
        interviewId,
        changes: [{ competencyId: retrieval, rating: 'clearly_shown' as const }],
      };
      const { previewId } = await assessment.previewScoreChange(ctx, input);
      await assessment.applyScoreChange(ctx, {
        ...input,
        previewId,
        reason: NOTE,
        idempotencyKey: crypto.randomUUID(),
      });
    });
  } finally {
    await db.$client.end();
  }
});

const region = (page: Page, name: string) => page.getByRole('region', { name });

for (const theme of themes) {
  test(`Scenario: Score history with reasons and Across roles, by keyboard, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: recruiter });
    await page.goto(`/app/candidates/${sara}?job=${saeId}`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    // "On this page" moves focus to the section's heading.
    const link = page.getByRole('navigation', { name: 'On this page' }).getByRole('link', {
      name: 'Interview history and score changes',
    });
    await expect(async () => {
      await link.focus();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('heading', { level: 2, name: 'Interview history and score changes' })).toBeFocused({
        timeout: 1000,
      });
    }).toPass();

    const steps = region(page, 'Interview history and score changes').getByRole('listitem');
    await expect(steps).toHaveCount(3);
    await expect(steps.first()).toContainText(/^Round 1 · \d{1,2} \w{3} \d{4}/);
    await expect(steps.first()).toContainText(`Retrieval and evaluation: Supporting to Medium. ${NOTE}`);
    await expect(steps.first()).toContainText('Evidence score 55 to 67, out of 100.');
    await expect(steps.nth(1)).toContainText(
      /^Evidence assessed · .*Evidence score unchanged at 55 of 100\. Assessed 2 times, nothing changed\.$/,
    );
    // Scenario: No history yet, as it was before the interview: only "Evidence assessed" with the first backed score.
    await expect(steps.last()).toContainText('Evidence assessed');
    await expect(steps.last()).toContainText('First assessment. Evidence score 55 of 100.');

    const jobs = region(page, 'Across your jobs');
    await expect(jobs).toContainText('One profile, however many jobs they apply to. They applied to 3 of your 3.');
    const job = (title: string) => jobs.getByRole('listitem').filter({ hasText: title });
    await expect(job('Senior AI Engineer')).toContainText('Senior AI Engineer · best fit, rank 1 of 1');
    await expect(job('Senior AI Engineer')).toContainText('67');
    await expect(job('Staff Backend Engineer')).toContainText('Staff Backend Engineer · rank 1 of 1');
    await expect(job('Staff Backend Engineer')).not.toContainText('best fit');
    // Scenario: A role without an approved rubric.
    await expect(job('Senior Product Designer')).toContainText('Not assessed: scoring guide not approved');
    await expectAccessible(page);

    // The scorecard page's Audit trail: the same history, with who made each change.
    await page.goto(`/app/interviews/${interviewId}`);
    const trail = region(page, 'Audit trail');
    await expect(trail.getByRole('listitem').first()).toContainText(
      /· \d{1,2} \w{3} \d{4}, \d{2}:\d{2} \([^)]+\) · by you/,
    );
    await expect(trail.getByRole('listitem').first()).toContainText(NOTE);
    await expect(trail.getByRole('listitem').first()).toContainText('Evidence score 55 to 67, out of 100.');
    await expect(trail.getByRole('listitem').nth(1)).toContainText(
      'Evidence score unchanged at 55 of 100. Assessed 2 times, nothing changed.',
    );
    await expect(trail.getByRole('listitem').last()).toContainText('· by you');
    await expectAccessible(page);
  });
}

// SAFETY: mutation check: ALTER POLICY job_scope ON jobs.job USING (true) alone -> still passed (the jobs repository's
// job-scope filter holds); with listJobs' jobInScope filter removed as well -> this test failed (not "1 of your 1")
test('Across your jobs never names a job the hiring owner is not granted', async ({ page }) => {
  await signIn(page, { email: owner });
  await page.goto(`/app/candidates/${sara}?job=${saeId}`);
  const jobs = region(page, 'Across your jobs');
  await expect(jobs).toContainText('They applied to 1 of your 1.');
  await expect(jobs.getByRole('listitem')).toHaveCount(1);
  await expect(page.locator('#content')).not.toContainText(/Staff Backend Engineer|Senior Product Designer/);
});
