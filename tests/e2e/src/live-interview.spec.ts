import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createIntake, findApplication } from '@credalent/intake/composition';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { expectSharedHeader } from './pageHeader.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-196, a step of J3: the live interview page. A workspace of its own, so the drafts these tests save touch no
// interview another spec reads: a Senior AI Engineer job with an approved scoring guide of two competencies, and Daniel
// Novak's Round 1 (a video round on the built-in plan, AIV-P2-095), started, with its creator as the interviewer.

let creator: string;
let interviewId: string;
/** Priya Nair's Round 1, with no time yet, for the schedule dialog's meeting link (AIV-P1-197). */
let toScheduleId: string;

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
  creator = `alex+live-interview-${stamp}@example.com`;
  const { workspaceId, creatorUserId } = await approvedWorkspace(creator, `Live interview ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const { approvedRubric } = createApprovedRubricReads();
    const interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication);
    await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for the live interview page.',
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
      for (const [i, displayName] of ['Daniel Novak', 'Priya Nair'].entries())
        await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
      const applications = await intake.listApplicationsForJob(ctx, job.id);
      const application = applications.find((a) => a.displayName === 'Daniel Novak');
      const priya = applications.find((a) => a.displayName === 'Priya Nair');
      if (!application || !priya) throw new Error('Daniel and Priya need applications.');
      ({ interviewId: toScheduleId } = await interviews.createInterview(ctx, {
        applicationId: priya.applicationId,
        round: 1,
        interviewerUserId: creatorUserId,
        competencyIds: rubric.competencies.map((c) => c.id),
      }));
      ({ interviewId } = await interviews.createInterview(ctx, {
        applicationId: application.applicationId,
        round: 1,
        interviewerUserId: creatorUserId,
        scheduledAt: new Date(),
        competencyIds: rubric.competencies.map((c) => c.id),
      }));
      await interviews.startInterview(ctx, interviewId);
    });
  } finally {
    await db.$client.end();
  }
});

// Every test saves the draft (the buttons save before they navigate): one at a time, so none writes an older copy back.
test.describe.configure({ mode: 'serial' });

const card = (page: Page, name: string) => page.getByRole('region', { name: new RegExp(`^${name}`) });

for (const theme of themes) {
  test(`Scenario: Start the live page from the scorecard, and come back by keyboard (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: creator });
    await page.goto(`/app/interviews/${interviewId}`);
    await page.getByRole('button', { name: 'Start video interview' }).click();

    await expect(page).toHaveURL(`/app/interviews/${interviewId}/live`);
    await expect(page).toHaveTitle('Live interview · Credalent');
    await expect(page.getByRole('heading', { level: 1, name: 'Round 1 with Daniel Novak' })).toBeVisible();
    await expectSharedHeader(page, 'Round 1 with Daniel Novak', 'Interviews');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(
      page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: /^Interviews/ }),
    ).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('region', { name: 'Video call' })).toContainText('No meeting link yet.');
    await expect(page.getByText(/^\d of 2 competencies rated$/)).toBeVisible();
    await expect(card(page, 'Retrieval and evaluation')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Submit scorecard' })).toHaveCount(0);
    await expectAccessible(page);

    // Keyboard: the one primary action goes back to the scorecard, where the interview is submitted.
    await page.getByRole('button', { name: 'End interview and review' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Round 1 scorecard: Daniel Novak' })).toBeVisible();
  });
}

test('Scenario: A rating and note on the live page are on the scorecard after "End interview and review"', async ({
  page,
}) => {
  const NOTE = 'Explained how the golden set was built and measured';
  await signIn(page, { email: creator });
  await page.goto(`/app/interviews/${interviewId}/live`);
  await expect(page.getByRole('heading', { level: 1, name: 'Round 1 with Daniel Novak' })).toBeVisible();

  // By keyboard: focus the rating, arrow to "Clearly shown", Tab to the note.
  const rating = card(page, 'Retrieval and evaluation').getByRole('radiogroup', { name: /^Your assessment/ });
  await rating.getByRole('radio', { name: 'Not shown' }).focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(rating.getByRole('radio', { name: 'Clearly shown' })).toBeChecked();
  await page.keyboard.press('Tab');
  const note = card(page, 'Retrieval and evaluation').getByLabel('What you saw or heard');
  await expect(note).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(NOTE);
  await expect(page.getByText('1 of 2 competencies rated')).toBeVisible();

  // Ended at once, inside the autosave delay: the button saves before the scorecard reads the draft.
  await page.getByRole('button', { name: 'End interview and review' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Round 1 scorecard: Daniel Novak' })).toBeVisible();
  await expect(card(page, 'Retrieval and evaluation').getByRole('radio', { name: 'Clearly shown' })).toBeChecked();
  await expect(card(page, 'Retrieval and evaluation').getByLabel('What you saw or heard')).toHaveValue(NOTE);
});

// AIV-P1-197: the meeting link, added from the Interviews row by the workspace's creator (an admin), opens the call in
// Teams beside the live page; in light, then dark (the second run goes through "Change meeting link"). After the tests above,
// which expect no link yet.
for (const theme of themes) {
  test(`Scenario: A Teams link added on the Interviews row opens the call from the live page (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    const TEAMS = 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_synthetic%40thread.v2/0';
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: creator });
    await page.goto('/app/interviews');
    await page.getByRole('button', { name: /^(Add|Change) meeting link for Daniel Novak$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Meeting link' });
    const field = dialog.getByLabel('Meeting link');
    // Another host is refused in the browser, and the message never repeats the link.
    await field.fill('https://evilzoom.us/j/1');
    await dialog.getByRole('button', { name: 'Save link' }).click();
    await expect(dialog.getByRole('alert')).toHaveText(
      'Paste the meeting link from your Teams, Google Meet or Zoom invitation.',
    );
    await expectAccessible(page);
    // By keyboard: replace the link and save with Enter.
    await field.focus();
    await page.keyboard.press('ControlOrMeta+A');
    await page.keyboard.type(TEAMS);
    await page.keyboard.press('Enter');
    await expect(page.getByText('Meeting link saved.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Change meeting link for Daniel Novak' })).toBeVisible();

    await page.goto(`/app/interviews/${interviewId}/live`);
    const join = page.getByRole('link', { name: /^Join the call in Teams/ });
    await expect(join).toHaveAttribute('href', TEAMS);
    await expect(join).toHaveAttribute('target', '_blank');
    await expect(join).toHaveAttribute('rel', 'noopener noreferrer');
    await expect(page.getByText('The call opens in its own window. Keep this page beside it.')).toBeVisible();
    await expectAccessible(page);
  });
}

test('Scenario: A Zoom link given in the schedule dialog opens the call in Zoom', async ({ page }) => {
  const ZOOM = 'https://us02web.zoom.us/j/81000000000';
  await signIn(page, { email: creator });
  await page.goto('/app/interviews');
  await page.getByRole('button', { name: 'Schedule Priya Nair' }).click();
  const dialog = page.getByRole('dialog', { name: 'Schedule Round 1' });
  await dialog.getByLabel('Date').fill(new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10));
  await dialog.getByLabel('Time (Asia/Dubai)').fill('11:00');
  await dialog.getByLabel('Meeting link (optional)').fill(ZOOM);
  await expectAccessible(page);
  await dialog.getByRole('button', { name: 'Schedule', exact: true }).click();
  // AIV-P2-090: the invitation preview follows a saved time; Not now sends the candidate nothing.
  await dialog.getByRole('button', { name: 'Not now' }).click();
  await expect(
    page.getByText(
      'Scheduled. The interviewer has the scorecard link and a calendar file. The candidate has not been contacted.',
    ),
  ).toBeVisible();
  await page.goto(`/app/interviews/${toScheduleId}/live`);
  await expect(page.getByRole('link', { name: /^Join the call in Zoom/ })).toHaveAttribute('href', ZOOM);
});
