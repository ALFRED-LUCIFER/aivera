import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb } from '@credalent/db/client';
import { createEvidenceRecords } from '@credalent/evidence/composition';
import { applicationRecords, createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-208, J2 step 4: team notes on a candidate's evidence profile. A workspace of its own: Sara Al Qahtani
// (synthetic) applies to Senior AI Engineer and QA Automation Engineer; Hassan Barakat, a hiring owner, is granted Senior
// AI Engineer only, and the recruiter has already left one note there for him to read.
let recruiter: string;
let owner: string;
let sara: string;
let saeId: string;
let qaId: string;
const SEEDED = 'Referee confirmed the dates on the CV.';
const BODY = 'Phone screen: available from January.';

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `ayesha+notes-${stamp}@example.com`;
  owner = `hassan+notes-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `Notes ${stamp}`);
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const ownerId = await syntheticUser(db, owner);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const candidates = createCandidates(workspaces, undefined, {
      audit,
      applications: applicationRecords,
      evidence: createEvidenceRecords(),
      candidateJob: createCandidateJobResolver(jobs),
    });
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      const job = async (title: string) => {
        const created = await jobs.createJob(ctx, {
          title,
          jobType: 'ai_llm_engineering',
          description: `${title}, synthetic e2e job for team notes.`,
          synthetic: true,
        });
        const { personId } = await receiveConfirmed(intake, ctx, {
          jobId: created.id,
          person: {
            displayName: 'Sara Al Qahtani',
            identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        sara = personId;
        return created.id;
      };
      saeId = await job('Senior AI Engineer');
      qaId = await job('QA Automation Engineer');
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: saeId });
      await candidates.addNote(ctx, { candidateId: sara, jobId: saeId, body: SEEDED });
    });
  } finally {
    await db.$client.end();
  }
});

const notes = (page: Page) => page.getByRole('region', { name: 'Notes', exact: true });

for (const theme of themes) {
  test(`Scenario: Adding and deleting a note, by keyboard, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: recruiter, name: 'Ayesha Perera' });

    // Scenario: Empty state, on a job with no notes; the other job's note is not listed.
    await page.goto(`/app/candidates/${sara}?job=${qaId}`);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(notes(page)).toContainText('No notes yet for this job.');
    await expect(notes(page)).not.toContainText(SEEDED);

    await page.goto(`/app/candidates/${sara}?job=${saeId}`);
    const panel = notes(page);
    await expect(panel).toContainText('Notes are for your team. They are not evidence and do not change the score.');
    const fit = await page
      .getByRole('heading', { level: 2, name: /Fit for/ })
      .locator('..')
      .innerText();

    // Scenario: too long. The field names the limit and nothing is saved.
    const field = panel.getByLabel('Add a note for this job');
    await field.fill('a'.repeat(2001));
    await expect(panel.getByText('A note can be up to 2,000 characters.')).toBeVisible();
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await panel.getByRole('button', { name: 'Add note' }).click();
    await expect(panel.getByRole('listitem')).toHaveCount(1);

    // Scenario: Adding a note shows it first, with its author and the time in the workspace time zone. By keyboard.
    await field.fill('');
    await field.focus();
    await page.keyboard.type(BODY);
    await page.keyboard.press('Tab');
    await expect(panel.getByRole('button', { name: 'Add note' })).toBeFocused();
    await page.keyboard.press('Enter');
    const first = panel.getByRole('listitem').first();
    await expect(first).toContainText(BODY);
    await expect(first).toContainText(/^Ayesha Perera · \d{1,2} \w{3} \d{4}, \d{2}:\d{2} \([^)]+\)/);
    await expect(field).toHaveValue('');
    // Scenario: A note is not evidence. The fit block reads as it did.
    expect(
      await page
        .getByRole('heading', { level: 2, name: /Fit for/ })
        .locator('..')
        .innerText(),
    ).toBe(fit);
    await expectAccessible(page);

    // Scenario: Only the author deletes a note. Delete, confirm, gone; the seeded note stays.
    await first.getByRole('button', { name: 'Delete' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Delete this note?' });
    await expect(dialog).toBeVisible();
    await expectAccessible(page);
    await dialog.getByRole('button', { name: 'Delete note' }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 2, name: 'Notes', exact: true })).toBeFocused();
    await expect(panel).not.toContainText(BODY);
    await expect(panel.getByRole('listitem')).toHaveCount(1);
    await expect(panel).toContainText(SEEDED);
  });
}

// Scenario: The job's team reads the note, and only its author may delete it.
test("Hassan, granted Senior AI Engineer, reads the recruiter's note and has no Delete on it", async ({ page }) => {
  await signIn(page, { email: owner, name: 'Hassan Barakat' });
  await page.goto(`/app/candidates/${sara}?job=${saeId}`);
  await expect(notes(page)).toContainText(SEEDED);
  await expect(notes(page).getByRole('button', { name: 'Delete' })).toHaveCount(0);
  // Scenario Outline: the job he is not granted is the 403 page.
  await page.goto(`/app/candidates/${sara}?job=${qaId}`);
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.locator('#content')).not.toContainText(SEEDED);
});
