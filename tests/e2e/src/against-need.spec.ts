import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-172, group 6: "Against what the job needs" on Sara Al Qahtani's profile, in a workspace of its own whose
// scores the assessment computed: the radar's axis labels give their full names to the keyboard, the badge matches the
// striped bar ("3 short, partly claimed"), and no empty band sits above the Fit card. Synthetic cast only.
const NEEDS = [
  // [name, needed, proven, claimed]
  ['LLM system deployment and reliability', 4, 1, 3],
  ['Cloud infrastructure management', 4, 1, 4],
  ['Retrieval and search', 2, 2, 2],
  ['Python service engineering', 3, 1, 1],
] as const;
let recruiter: string;
let profilePath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `ayesha+needs-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `Needs ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Applied AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Applied AI Engineer, synthetic e2e job for the profile against the need.',
        synthetic: true,
        hiringOwnerUserId: null,
      });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: NEEDS.map(([name, levelNeeded]) => ({
          name,
          evidenceExpected: `Evidence of ${name.toLowerCase()}`,
          weightPercent: 25,
          levelNeeded,
          type: 'mandatory' as const,
          origin: 'from_description' as const,
        })),
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, made.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const idOf = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';
      const { personId } = await receiveConfirmed(intake, ctx, {
        jobId: job.id,
        person: {
          displayName: 'Sara Al Qahtani',
          identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
          synthetic: true,
        },
        source: 'linkedin',
        fileIds: [crypto.randomUUID()],
      });
      const capturedAt = new Date('2026-11-10T08:00:00.000Z');
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'repository',
          label: 'support-assistant',
          url: 'https://code.credalent.example/sara/support-assistant',
          blobFileId: null,
          capturedAt,
          checkedAt: new Date('2026-11-12T08:00:00.000Z'),
          checkMethod: 'Commit history',
        },
        items: NEEDS.map(([name, , proven]) => ({
          excerpt: `authored the ${name.toLowerCase()} work, 120 of 140 commits`,
          excerptSpan: null,
          provenance: 'corroborated' as const,
          strength: 'strong' as const,
          limit: 'Shows the code, not its use.',
          competencies: [{ jobId: job.id, competencyId: idOf(name), level: proven }],
        })),
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'cv',
          label: 'CV',
          url: null,
          blobFileId: null,
          capturedAt,
          checkedAt: null,
          checkMethod: null,
        },
        items: NEEDS.filter(([, , proven, claimed]) => claimed > proven).map(([name, , , claimed]) => ({
          excerpt: `Ran ${name.toLowerCase()} for a travel marketplace.`,
          excerptSpan: 'page 1',
          provenance: 'claim' as const,
          strength: 'supporting' as const,
          limit: 'CV statement only; nothing to inspect yet.',
          competencies: [{ jobId: job.id, competencyId: idOf(name), level: claimed }],
        })),
        synthetic: true,
      });
      await assessment.assessCandidate(ctx, {
        candidateId: personId,
        jobId: job.id,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
      });
      profilePath = `/app/candidates/${personId}?job=${job.id}`;
    });
  } finally {
    await db.$client.end();
  }
});

async function openProfile(page: Page) {
  await signIn(page, { email: recruiter });
  await page.goto(profilePath);
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
}
const section = (page: Page) => page.getByRole('region', { name: 'Against what the job needs' });
const radar = (page: Page) => section(page).getByRole('group', { name: /^Radar of 4 competencies/ });

// SAFETY: mutation check: `counts` in modules/assessment/src/domain/assess.ts made a claim count in the backed score ->
// this test failed (the partly claimed row read "1 short" against a claimed level counted as proven)
for (const theme of themes) {
  test(`Scenarios: Axis labels give the full name, The badge matches the striped bar, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openProfile(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // Scenario Outline: The badge matches the striped bar.
    for (const [name, badge] of [
      ['LLM system deployment and reliability', '3 short, partly claimed'],
      ['Cloud infrastructure management', '3 short, claimed'],
      ['Retrieval and search', 'At the needed level'],
      ['Python service engineering', '2 short'],
    ] as const) {
      const row = section(page).getByRole('listitem').filter({ hasText: name });
      await expect(row.getByText(badge, { exact: true })).toBeVisible();
      await expect(row.getByText(badge, { exact: true }).locator('svg[aria-hidden="true"]')).toHaveCount(1);
    }
    // Scenario: Axis labels give the full name, by keyboard: each label is a tab stop named in full, in axis order.
    const label = radar(page).getByRole('img', { name: 'LLM system deployment and reliability' });
    await expect(label.locator('title')).toHaveText('LLM system deployment and reliability');
    await expect(label.locator('tspan')).toHaveText(['LLM system', 'deployment and', 'reliability']);
    await expect(radar(page)).not.toContainText('…');
    await label.focus();
    await expect(label).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(radar(page).getByRole('img', { name: 'Cloud infrastructure management' })).toBeFocused();
    // The text equivalent names every competency in full.
    for (const [name] of NEEDS) await expect(radar(page)).toHaveAttribute('aria-label', new RegExp(name));
    // The claimed outline is one closed shape, with a dot where a claim is above what is proven.
    await expect(radar(page).locator('polygon[stroke-dasharray]')).toHaveAttribute('points', /^(\S+ ){3}\S+$/);
    await expect(radar(page).locator('circle')).toHaveCount(2);
    await expectAccessible(page);
  });
}

// Since AIV-P1-264 the summary (board S.4) is the first card under the links; the Fit card is under "Full detail".
test('Scenario: No empty gap above the first card at 1440 px', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openProfile(page);
  const links = await page.getByRole('navigation', { name: 'On this page' }).boundingBox();
  const fit = await page
    .locator('#glance')
    .locator('xpath=ancestor::*[contains(@class, "rounded-card")][1]')
    .boundingBox();
  // The column's own gap (24 px) and nothing more.
  expect((fit?.y ?? 0) - ((links?.y ?? 0) + (links?.height ?? 0))).toBeLessThanOrEqual(26);
});
