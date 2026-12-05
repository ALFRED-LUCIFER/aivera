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
import { expectAccessible } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-281, a step of J3: Ayesha schedules Round 1 for Youssef Aziz with Huda Client, the job's hiring owner, on the
// panel; each has an interview and scorecard of their own, so the round reads "0 of 2 scorecards in". A guest
// interviewer is invited from the Schedule dialog as a job-scoped interviewer who signs in (the owner's option (b)).
// Then Huda is marked "not taking part", with a reason. A workspace of its own; synthetic cast (personas.md). The
// refusals, the guest's scope and the audit entries are tests/integration/src/interviews.test.ts.

let ayesha: string;
/** Huda's name as the interviewer picker reads it: her account's name (synthetic accounts are named from the email). */
let hudaOption: string;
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
  ayesha = `ayesha.panel.${stamp}@example.com`;
  const created = await approvedWorkspace(ayesha, `RECRUIT-SUPER panel ${stamp}`);
  const pool = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(pool);
    const workspaces = createWorkspaces(pool, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    hudaOption = `huda.panel.${stamp}`;
    const huda = await syntheticUser(pool, `${hudaOption}@example.com`);
    await withWorkspace(pool, created.workspaceId, (tx) =>
      tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status, title)
        values (${created.workspaceId}, ${huda}, 'hiring_owner', 'active', 'Huda Client')`),
    );
    await workspaces.withWorkspace({ userId: created.creatorUserId }, created.workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior QA Automation Engineer (E2E run 6 Dec)',
        jobType: 'ai_llm_engineering',
        description: 'Senior QA Automation Engineer, synthetic e2e job for the interview panel.',
        synthetic: true,
      });
      await workspaces.grantJobAccess(ctx, { userId: huda, jobId: job.id });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable test automation.',
        competencies: [competency('Test automation', 60), competency('Release quality', 40)],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await approvedRubric(ctx.tx, created.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      await receiveConfirmed(intake, ctx, {
        jobId: job.id,
        person: {
          displayName: 'Youssef Aziz',
          identifiers: [
            { type: 'email', value: `youssef.aziz+${stamp}@example.com` },
            { type: 'cv_hash', value: `${stamp}`.padStart(64, '0') },
          ],
          synthetic: true,
        },
        source: 'linkedin',
        fileIds: [crypto.randomUUID()],
      });
      const [application] = await intake.listApplicationsForJob(ctx, job.id);
      await interviews.createInterview(ctx, {
        applicationId: application?.applicationId ?? '',
        round: 1,
        interviewerUserId: created.creatorUserId,
        competencyIds: rubric.competencies.map((c) => c.id),
      });
    });
  } finally {
    await pool.$client.end();
  }
});

test('Scenario: Schedule Round 1 with a panel, invite a guest, then mark one not taking part', async ({ page }) => {
  await signIn(page, { email: ayesha });
  await page.goto('/app/interviews');
  await expect(() => page.getByRole('button', { name: 'Schedule Youssef Aziz' }).click({ timeout: 1000 })).toPass();
  const dialog = page.getByRole('dialog', { name: 'Schedule Round 1' });
  await dialog.getByRole('checkbox', { name: hudaOption }).check();
  await dialog.getByLabel('Date').fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await dialog.getByLabel('Time (Asia/Dubai)').fill('10:00');

  // Scenario (option b): a guest interviewer is invited for this job only, and signs in before joining the round.
  await dialog.getByRole('button', { name: 'Invite a guest interviewer' }).click();
  const guest = page.getByRole('dialog', { name: 'Invite a guest interviewer' });
  await guest.getByLabel('Name').fill('Daniel Reyes');
  await guest.getByLabel('Email').fill('daniel.reyes@example.com');
  await expect(guest.getByLabel('Reason, recorded in the audit log')).toHaveValue('Interviews for this job');
  await expect(guest).toContainText(
    'Daniel Reyes gets access to Senior QA Automation Engineer (E2E run 6 Dec) only, as an interviewer, once they accept and sign in.',
  );
  await expectAccessible(page);
  await guest.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(guest).toBeHidden();
  await expect(dialog.getByText('Invitation emailed to daniel.reyes@example.com.')).toBeVisible();

  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  const preview = dialog.getByRole('region', { name: 'Preview: invitation to Youssef Aziz' });
  await preview.getByRole('button', { name: 'Not now' }).click();
  const rows = page.getByRole('row').filter({ hasText: 'Youssef Aziz' });
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('0 of 2 scorecards in');

  // Scenario: The round completes when every interviewer has submitted, or is marked not taking part.
  // Huda's row reads her title or her account's name; the recruiter's own row reads "You".
  await page
    .getByRole('button', {
      name: new RegExp(`^(Huda Client|${hudaOption}) is not taking part in the round with Youssef Aziz$`),
    })
    .click();
  const card = page.getByRole('dialog', { name: /is not taking part in Round 1$/ });
  await expect(card.getByRole('button', { name: 'Confirm' })).toBeDisabled();
  await card.getByLabel('Reason, recorded in the audit log').fill('Travelling that day');
  await expectAccessible(page);
  await card.getByRole('button', { name: 'Confirm' }).click();
  await expect(card).toBeHidden();
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).not.toContainText('scorecards in');
});
