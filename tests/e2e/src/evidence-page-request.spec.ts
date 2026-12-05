import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import type { RecordEvidenceInput } from '@credalent/evidence';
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
import { expectAccessible } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-107, a step of J2: "Request evidence from 3" on the Evidence page opens the shared evidence request preview and
// sends only on "Send 3 requests". A workspace of its own, following up after 3 days, at most once: Priya Nair, Omar Al
// Suwaidi and Maria Santos each have one claim on a Senior AI Engineer job and a request in "Draft ready" with a message
// saved on it (so no model or template is involved) and an email on record. The email is queued (OUTBOUND on); nothing
// is delivered here. Serial: the dark run cancels, the light run sends the three drafts.
test.describe.configure({ mode: 'serial' });

const PEOPLE = ['Priya Nair', 'Omar Al Suwaidi', 'Maria Santos'];
let creator: string;
let workspaceId: string;
let jobId: string;

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

const item = (
  candidateId: string,
  competencyId: string,
  provenance: 'claim' | 'corroborated',
  excerpt: string,
): RecordEvidenceInput => ({
  candidateId,
  source: {
    kind: provenance === 'claim' ? 'cv' : 'repository',
    label: provenance === 'claim' ? 'CV' : 'rag-service',
    url: provenance === 'claim' ? null : 'https://code.credalent.example/candidate/rag-service',
    blobFileId: null,
    capturedAt: new Date('2026-11-10T08:00:00.000Z'),
    checkedAt: provenance === 'claim' ? null : new Date('2026-11-12T08:00:00.000Z'),
    checkMethod: provenance === 'claim' ? null : 'Commit history',
  },
  items: [
    {
      excerpt,
      excerptSpan: provenance === 'claim' ? 'page 1' : null,
      provenance,
      strength: provenance === 'claim' ? 'supporting' : 'strong',
      limit: 'Synthetic limit statement.',
      competencies: [{ jobId, competencyId, level: 4 }],
    },
  ],
  synthetic: true,
});

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `ap+evidence-page-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Evidence page ${stamp}`);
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
      await workspaces.updateSettings(ctx, { evidenceFollowUpAfterDays: 3, evidenceFollowUpMax: 1 });
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for evidence requests from the Evidence page.',
        synthetic: true,
      });
      jobId = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [competency('Python service engineering', 60), competency('Cost and reliability', 40)],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const [python, cost] = ['Python service engineering', 'Cost and reliability'].map(
        (name) => rubric.competencies.find((c) => c.name === name)?.id ?? '',
      );
      for (const [i, name] of PEOPLE.entries()) {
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
        await evidence.recordEvidence(ctx, item(personId, python ?? '', 'corroborated', 'authored 301 of 340 commits'));
        await evidence.recordEvidence(ctx, item(personId, cost ?? '', 'claim', 'cut inference cost by 40%'));
        await assessment.assessCandidate(ctx, {
          candidateId: personId,
          jobId: job.id,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
        });
        await ctx.tx.execute(
          sql`update candidates.person set emails = array[${`applicant${i + 1}.${stamp}@example.com`}] where id = ${personId}`,
        );
        const draft = await evidence.createDraftRequest(ctx, { candidateId: personId, jobId: job.id });
        await evidence.saveRequestMessage(
          ctx,
          draft.id,
          `Hi ${name.split(' ')[0] ?? ''}, could you share anything that shows the inference cost cut?`,
        );
      }
    });
  } finally {
    await db.$client.end();
  }
});

/** The job's requests and the emails each queued, by status. */
const requests = async () => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ status: string; emails: number; afterDays: number; maxCount: number }>(sql`select r.status,
        (select count(*)::int from notifications.message m where m.caused_by::text = r.id::text) as emails,
        r.follow_up_after_days as "afterDays", r.follow_up_max_count as "maxCount"
        from evidence.request r where r.job_id = ${jobId} order by r.status`),
    );
  } finally {
    await db.$client.end();
  }
};

async function openEvidence(page: Page, theme: 'light' | 'dark') {
  await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
  await signIn(page, { email: creator });
  await page.goto(`/app/jobs/${jobId}/evidence`);
  await expect(page).toHaveTitle('Senior AI Engineer: Evidence · Credalent', { timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}
const preview = (page: Page) => page.getByRole('region', { name: 'Preview: evidence requests to 3 people' });
const CONSEQUENCE =
  'Priya Nair, Omar Al Suwaidi, and Maria Santos each get a message naming only their own gaps, with a two-minute upload page. Reminders after 3 days, at most once. Replies go to you.';

/** "Request evidence from 3"; a click before the page hydrates is lost, so it is pressed until the preview opens. */
async function openPreview(page: Page) {
  const button = page.getByRole('button', { name: 'Request evidence from 3' });
  await expect(async () => {
    if ((await preview(page).count()) === 0) await button.click({ timeout: 1000 });
    await expect(preview(page)).toBeVisible({ timeout: 2000 });
  }).toPass();
}

test('Scenario: Cancel sends nothing, by keyboard (dark, axe)', async ({ page }) => {
  await openEvidence(page, 'dark');
  const button = page.getByRole('button', { name: 'Request evidence from 3' });
  // A key press before the page hydrates is lost, so Enter is pressed until the preview opens.
  await expect(async () => {
    await button.focus();
    if ((await preview(page).count()) === 0) await page.keyboard.press('Enter');
    await expect(preview(page)).toBeVisible({ timeout: 2000 });
  }).toPass();
  // Focus moves into the preview: the first message.
  await expect(preview(page).getByRole('textbox', { name: 'Message to Priya Nair' })).toBeFocused();
  await expect(preview(page).getByText('Not sent yet')).toBeVisible();
  await expect(preview(page)).toContainText(CONSEQUENCE);
  await expectAccessible(page);
  await page.keyboard.press('Escape');
  await expect(preview(page)).toHaveCount(0);
  expect((await requests()).map(({ status, emails }) => ({ status, emails }))).toEqual(
    PEOPLE.map(() => ({ status: 'draft', emails: 0 })),
  );
});

test('Scenario: Preview, then send: cancel, preview again, "Send 3 requests" (light, axe)', async ({ page }) => {
  await openEvidence(page, 'light');
  await openPreview(page);
  await expectAccessible(page);
  await preview(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(preview(page)).toHaveCount(0);
  await openPreview(page);
  await expect(preview(page).getByText('Not sent yet')).toBeVisible();
  await expect(preview(page)).toContainText(CONSEQUENCE);
  await expect(
    preview(page).getByRole('checkbox', { name: 'Follow up automatically after 3 days, at most once' }),
  ).toBeChecked();
  // Nothing is queued until "Send 3 requests" (AGENTS.md 1.5).
  expect((await requests()).every((r) => r.status === 'draft' && r.emails === 0)).toBe(true);
  await preview(page).getByRole('button', { name: 'Send 3 requests' }).click();
  await expect(page.getByText('3 evidence requests sent. My desk will tell you if anyone goes quiet.')).toBeVisible();
  // Each sent with the workspace's policy, its own email queued.
  expect(await requests()).toEqual(PEOPLE.map(() => ({ status: 'sent', emails: 1, afterDays: 3, maxCount: 1 })));
  // The page re-reads the requests: no drafts are left.
  const none = page.getByRole('button', { name: 'Request evidence', exact: true });
  await expect(none).toBeDisabled();
  await expect(page.getByText("Draft a request from a candidate's profile or the Evidence tab first")).toBeVisible();
  await expect(page.getByRole('table', { name: 'Evidence by competency, in ranking order' })).not.toContainText(
    'Draft ready',
  );
  await expectAccessible(page);
});
