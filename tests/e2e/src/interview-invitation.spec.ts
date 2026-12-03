import { createHmac, hkdfSync } from 'node:crypto';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createIntake, findApplication } from '@credalent/intake/composition';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P2-090, a step of J3: schedule, preview the candidate's invitation, "Send invitation", "Sent"; then her signed
// "Ask us to delete your data" link. A workspace of its own: a Senior AI Engineer job with an approved scoring guide and
// Round 1 interviews with no time yet for Sara Al Qahtani and Arjun Menon. The email is queued (OUTBOUND on); nothing
// is delivered here. Synthetic cast (personas.md).

// Sara's link as her email carries it, signed with the e2e server's NOTIFICATIONS_ENCRYPTION_KEY (playwright.config.ts)
// as modules/notifications/src/infrastructure/deleteLink.ts signs it. Its composition is not imported: it loads the
// JSX email templates, which this package does not compile.
const E2E_KEY = Buffer.from('e2e-only-not-a-secret-e2e-only!!');
function deleteToken(workspace: string, candidate: string) {
  const key = Buffer.from(hkdfSync('sha256', E2E_KEY, Buffer.alloc(0), 'credalent notifications delete link v1', 32));
  const ids = Buffer.from(`${workspace}${candidate}`.replaceAll('-', ''), 'hex');
  return Buffer.concat([ids, createHmac('sha256', key).update(ids).digest()]).toString('base64url');
}

let creator: string;
let workspaceId: string;
const candidateIds: Record<string, string> = {};

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

const db = () => createDb(databaseUrl, { max: 1 });

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `alex+invitation-${stamp}@example.com`;
  const created = await approvedWorkspace(creator, `Invitation ${stamp}`);
  workspaceId = created.workspaceId;
  const pool = db();
  try {
    const audit = createAudit(pool);
    const workspaces = createWorkspaces(pool, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    await workspaces.withWorkspace({ userId: created.creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for the interview invitation.',
        synthetic: true,
      });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [competency('Retrieval and evaluation', 60), competency('Cost and reliability', 40)],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      for (const [i, displayName] of ['Sara Al Qahtani', 'Arjun Menon'].entries())
        await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName,
            identifiers: [
              { type: 'email', value: `${displayName.toLowerCase().replaceAll(' ', '.')}+${stamp}@example.com` },
              { type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') },
            ],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
      for (const application of await intake.listApplicationsForJob(ctx, job.id)) {
        const { interviewId } = await interviews.createInterview(ctx, {
          applicationId: application.applicationId,
          round: 1,
          interviewerUserId: created.creatorUserId,
          competencyIds: rubric.competencies.map((c) => c.id),
        });
        const [row] = await ctx.tx.execute<{ candidate_id: string }>(
          sql`select candidate_id from interviews.interview where id = ${interviewId}`,
        );
        candidateIds[application.displayName ?? ''] = row?.candidate_id ?? '';
      }
    });
  } finally {
    await pool.$client.end();
  }
});

test.describe.configure({ mode: 'serial' });

/** Runs `work` in the spec's workspace, as the app role (row-level security applies). */
async function inWorkspace<T>(work: Parameters<typeof withWorkspace<T>>[2]): Promise<T> {
  const pool = db();
  try {
    return await withWorkspace(pool, workspaceId, work);
  } finally {
    await pool.$client.end();
  }
}

/** Emails of `template` queued in the workspace: only Sara's invitation is ever sent here. */
const queued = async (template = 'interview-invitation') =>
  (
    await inWorkspace((tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.message where template = ${template}`),
    )
  )[0]?.n ?? 0;

/** Opens Schedule for `name`, fills next week at `time`, and saves; each candidate at their own hour, so none clash. */
async function schedule(page: import('@playwright/test').Page, name: string, time: string) {
  await page.goto('/app/interviews');
  await expect(() => page.getByRole('button', { name: `Schedule ${name}` }).click({ timeout: 1000 })).toPass();
  const dialog = page.getByRole('dialog', { name: 'Schedule Round 1' });
  await dialog.getByLabel('Date').fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await dialog.getByLabel('Time (Asia/Dubai)').fill(time);
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  return dialog.getByRole('region', { name: `Preview: invitation to ${name}` });
}

test('Scenario: Not now contacts nobody', async ({ page }) => {
  await signIn(page, { email: creator });
  const card = await schedule(page, 'Arjun Menon', '09:00');
  await expect(card).toContainText('Not sent yet');
  await card.getByRole('button', { name: 'Not now' }).click();
  await expect(
    page.getByText(
      'Scheduled. The interviewer has the scorecard link and a calendar file. The candidate has not been contacted.',
    ),
  ).toBeVisible();
  expect(await queued()).toBe(0);
  // AIV-P2-091: the interviewer is emailed on "Not now" too.
  expect(await queued('interview-scheduled')).toBe(1);
});

test('Scenario: The invitation is drafted as a preview, and Send invitation queues one email, by keyboard', async ({
  page,
}) => {
  await signIn(page, { email: creator });
  const card = await schedule(page, 'Sara Al Qahtani', '11:00');
  await expect(card).toContainText('Not sent yet');
  await expect(card).toContainText('An update on your application: Senior AI Engineer');
  await expect(card).toContainText('Round 1');
  await expect(card).toContainText('11:00 Gulf time');
  await expect(card).toContainText('About 45 minutes');
  await expect(card).toContainText('Reply to this email if this time does not suit you.');
  await expect(card).toContainText('Nothing changes until you confirm.');
  await expect(card).not.toContainText('Choose a time');
  await expectAccessible(page);
  // Keyboard: Send invitation is the card's first action.
  await card.getByRole('button', { name: 'Send invitation' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Sent. The candidate has the invitation, and replies come to you.')).toBeVisible();
  expect(await queued()).toBe(1);
  expect(await queued('interview-scheduled')).toBe(2);
});

for (const theme of themes)
  test(`Scenario: The candidate asks for her data to be deleted, by keyboard, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const sara = candidateIds['Sara Al Qahtani'] ?? '';
    const token = deleteToken(workspaceId, sara);
    await page.goto(`/l/delete/${token}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Ask us to delete your data' })).toBeVisible();
    await expectAccessible(page);
    const ask = page.getByRole('button', { name: 'Ask us to delete my data' });
    await ask.focus();
    await page.keyboard.press('Enter');
    // The first run records it; the second (the other theme) finds it already in.
    await expect(page.getByText(/We have your request|We already have your request/)).toBeVisible();
    await page.reload();
    await page.getByRole('button', { name: 'Ask us to delete my data' }).click();
    await expect(page.getByText('We already have your request. You do not need to ask again.')).toBeVisible();
    await expectAccessible(page);
    const [row] = await inWorkspace((tx) =>
      tx.execute<{ requests: number; audited: number }>(sql`select
        (select count(*)::int from candidates.deletion_request where candidate_id = ${sara}) as requests,
        (select count(*)::int from audit.entry where action = 'candidate.deletion_requested' and subject_id = ${sara}) as audited`),
    );
    expect(row).toEqual({ requests: 1, audited: 1 });
  });

test('Scenario: A changed link is refused', async ({ page }) => {
  const token = deleteToken(workspaceId, candidateIds['Arjun Menon'] ?? '');
  const changed = `${token.slice(0, 10)}${token[10] === 'A' ? 'B' : 'A'}${token.slice(11)}`;
  await page.goto(`/l/delete/${changed}`);
  await expect(page.getByText('This link is not valid', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask us to delete my data' })).toHaveCount(0);
  await expectAccessible(page);
});
