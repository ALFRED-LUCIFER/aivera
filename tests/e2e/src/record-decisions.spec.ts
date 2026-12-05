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

// AIV-P2-012 and AIV-P1-217, the J3 step "record decisions": a recruiter (not an admin) records a decision for each of
// the three people in "Round 2 shortlist: Senior AI Engineer", by keyboard, after a preview. Its own workspace, so nothing
// another spec reads changes: the Head of Engineering, hiring owner named on the job, sees the choices read-only and
// reviews them, a hiring owner granted only another job is refused the page. The stage change runs in the worker (intake's
// DecisionsRecorded.v1 consumer), which this app does not run: tests/integration/src/record-decisions.test.ts proves it.
// Serial: the recording test comes after the ones that need the pack undecided.
test.describe.configure({ mode: 'serial' });

const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
// AIV-P1-272: each candidate has their own reason; the starting reason fills only the ones still empty.
const WHY = 'Round 1 scorecard and evidence reviewed';
const ARJUN_WHY = 'Retrieval evidence is short of the level the job needs';
const HUDA_WHY = 'Mandatory product judgement evidence requested first';
let recruiter: string;
let zaid: string;
let owner: string;
let otherOwner: string;
let workspaceId: string;
let packPath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `alex+decide-${stamp}@example.com`;
  zaid = `zaid+decide-${stamp}@example.com`;
  owner = `hassan+decide-${stamp}@example.com`;
  otherOwner = `faisal+decide-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `Decide ${stamp}`);
  workspaceId = made.workspaceId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const zaidId = await syntheticUser(db, zaid);
    const ownerId = await syntheticUser(db, owner);
    const otherOwnerId = await syntheticUser(db, otherOwner);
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
          (${made.workspaceId}, ${zaidId}, 'recruiter', 'active'),
          (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active'),
          (${made.workspaceId}, ${otherOwnerId}, 'hiring_owner', 'active')`,
      );
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for recording decisions.',
        synthetic: true,
        hiringOwnerUserId: ownerId,
      });
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: job.id });
      const other = await jobs.createJob(ctx, {
        title: 'Platform Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Platform Engineer, synthetic e2e job a hiring owner is granted instead.',
        synthetic: true,
      });
      await workspaces.grantJobAccess(ctx, { userId: otherOwnerId, jobId: other.id });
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
      const { packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members,
      });
      packPath = `/app/jobs/${job.id}/packs/${packId}`;
    });
  } finally {
    await db.$client.end();
  }
});

/** Each recorded decision's audit note, sorted (AIV-P1-272: each candidate's own reason). */
async function auditedReasons() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) =>
      (
        await tx.execute<{ note: string }>(
          sql`select note from audit.entry where action = 'decision.recorded' order by note`,
        )
      ).map((row) => row.note),
    );
  } finally {
    await db.$client.end();
  }
}

/** What the decisions wrote, and anything that could reach a candidate, in this spec's workspace. */
async function stored() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => {
      const n = async (query: ReturnType<typeof sql>) => Number((await tx.execute<{ n: number }>(query))[0]?.n);
      return {
        decisions: await n(sql`select count(*)::int as n from decisions.decision`),
        audited: await n(sql`select count(*)::int as n from audit.entry where action = 'decision.recorded'`),
        messages: await n(sql`select count(*)::int as n from notifications.message`),
        emails: await n(sql`select count(*)::int as n from notifications.outbox`),
      };
    });
  } finally {
    await db.$client.end();
  }
}

/** What is stored about Sara in this spec's workspace (AIV-P1-174). */
async function knownAboutSara() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => {
      const [row] = await tx.execute(sql`select f.salary_min_minor, f.salary_max_minor, f.salary_currency, f.location
        from decisions.member_facts f join decisions.pack_member m using (workspace_id, pack_id, candidate_id)
        where m.position = 0`);
      return row;
    });
  } finally {
    await db.$client.end();
  }
}

async function openPack(page: Page, email: string) {
  await signIn(page, { email });
  await page.goto(packPath);
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
}
const group = (page: Page, name: string) => page.getByRole('radiogroup', { name: `Your decision for ${name}` });
const record = (page: Page) => page.getByRole('button', { name: 'Record decisions' });

test('Scenario Outline: Who may record: the named hiring owner sees the choices read-only, with no way to record', async ({
  page,
}) => {
  await openPack(page, owner);
  await expect(page.getByText("Only the job's recruiters and admins can record decisions.")).toBeVisible();
  for (const name of NAMES) {
    await expect(group(page, name).getByRole('radio')).toHaveCount(3);
    for (const radio of await group(page, name).getByRole('radio').all()) {
      await expect(radio).toBeDisabled();
      await expect(radio).not.toBeChecked();
    }
  }
  await expect(record(page)).toHaveCount(0);
  // AIV-P1-272, "Only recruiters and admins record": he sees no reason fields.
  await expect(page.getByRole('textbox', { name: /reason/i })).toHaveCount(0);
});

test('Scenario Outline: Who may record: an admin not named as hiring owner gets the choices', async ({ page }) => {
  await openPack(page, recruiter);
  await expect(page.getByText(/^You record the decision for this job\./)).toBeVisible();
  await expect(record(page)).toBeVisible();
  for (const name of NAMES) await expect(group(page, name).getByRole('radio').first()).toBeEnabled();
});

// AIV-P1-174: the recruiter's note for the hiring owner and what she knows about Sara, before anyone decides.
test('Scenarios: The recruiter saves a note and records what she knows about one candidate, by keyboard; reloaded, both stay', async ({
  page,
}) => {
  await openPack(page, recruiter);
  const note = page.getByRole('textbox', { name: 'Note for the hiring owner' });
  await note.fill('Sara and Arjun are both free next week. Huda needs a Sunday slot.');
  await page.getByRole('button', { name: 'Save note' }).click();
  await expect(page.getByText('Note saved.')).toBeVisible();

  const open = page.getByRole('button', { name: 'Add what you know about Sara Al Qahtani' });
  const dialog = page.getByRole('dialog', { name: 'What you know about Sara Al Qahtani' });
  // Enter opens the dialog, repeated until the page has hydrated; focus lands on its first field.
  await expect(async () => {
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await expect(dialog.getByText('Shown to the hiring owner as not checked by Credalent.')).toBeVisible();
  await expect(dialog.getByRole('textbox', { name: 'Notice period, in days' })).toBeFocused();
  await page.keyboard.type('30');
  await page.keyboard.press('Tab');
  await page.keyboard.type('35000');
  await page.keyboard.press('Tab');
  await page.keyboard.type('45000');
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('combobox', { name: 'Currency' })).toHaveValue('AED');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Dubai');
  await page.keyboard.press('Tab');
  await page.keyboard.type('English, Arabic');
  await page.keyboard.press('Tab');
  await page.keyboard.type('Weekdays after 4 pm');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  // Focus returns to the member's button, which now reads "Edit what you know".
  await expect(page.getByRole('button', { name: 'Edit what you know about Sara Al Qahtani' })).toBeFocused();
  expect(await knownAboutSara()).toEqual({
    salary_min_minor: 3_500_000,
    salary_max_minor: 4_500_000,
    salary_currency: 'AED',
    location: 'Dubai',
  });

  await page.reload();
  await expect(note).toHaveValue('Sara and Arjun are both free next week. Huda needs a Sunday slot.');
  await page.getByRole('button', { name: 'Edit what you know about Sara Al Qahtani' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Location' })).toHaveValue('Dubai');
  await expect(dialog.getByRole('textbox', { name: 'Languages' })).toHaveValue('English, Arabic');
  // The values stay in the database: none is in the address bar or the browser's storage.
  expect(page.url()).not.toMatch(/Dubai|AED|Weekdays/);
  const storage = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(storage).not.toMatch(/Dubai|AED|Weekdays|Sunday/);
});

for (const theme of themes) {
  test(`axe passes on the pack note and the "what you know" dialog (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPack(page, recruiter);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByRole('textbox', { name: 'Note for the hiring owner' })).toBeVisible();
    await expectAccessible(page);
    const dialog = page.getByRole('dialog', { name: 'What you know about Arjun Menon' });
    await expect(async () => {
      await page.getByRole('button', { name: 'Add what you know about Arjun Menon' }).click({ timeout: 1000 });
      await expect(dialog).toBeVisible({ timeout: 500 });
    }).toPass();
    await dialog.getByRole('textbox', { name: 'Notice period, in days' }).fill('200');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.getByText('Give whole days from 0 to 180.')).toBeVisible();
    await expectAccessible(page);
  });
}

test('Scenario Outline: Only the job’s recruiters and admins may write: the hiring owner sees no note field and no "Add what you know"', async ({
  page,
}) => {
  await openPack(page, owner);
  await expect(page.getByRole('textbox', { name: 'Note for the hiring owner' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /what you know/ })).toHaveCount(0);
});

// AIV-P1-172 "The current step looks the same on every job page": a pack's own page is under Decision.
test("a pack's own page marks Decision as the current step, with the same outline as the job's Decision page", async ({
  page,
}) => {
  await openPack(page, recruiter);
  const current = page
    .getByRole('navigation', { name: 'Stages of this job' })
    .getByRole('link')
    .and(page.locator('[aria-current="page"]'));
  await expect(current).toHaveCount(1);
  await expect(current).toHaveText(/^7Decision/);
  const look = () =>
    current.evaluate((el) => [getComputedStyle(el).borderTopColor, getComputedStyle(el).backgroundColor]);
  const onPack = await look();
  await page.goto(packPath.replace(/\/packs\/.*$/, '/pack'));
  await expect(current).toHaveText(/^7Decision/);
  expect(await look()).toEqual(onPack);
});

for (const theme of themes) {
  test(`axe passes on the decisions preview with each "Give a reason" shown (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPack(page, zaid);
    // Space chooses the focused option, repeated until the page has hydrated.
    for (const name of NAMES) {
      const hold = group(page, name).getByRole('radio', { name: 'Hold' });
      await expect(async () => {
        await hold.focus();
        await page.keyboard.press('Space');
        await expect(hold).toBeChecked({ timeout: 250 });
      }).toPass();
    }
    await record(page).click();
    const preview = page.getByRole('region', { name: 'Preview: record 3 decisions' });
    await expect(preview.getByRole('alert')).toHaveCount(0);
    await preview.getByRole('button', { name: 'Record 3 decisions' }).click();
    await expect(preview.getByRole('alert')).toHaveText(NAMES.map((name) => `Give a reason for ${name}`));
    await expect(preview.getByRole('textbox', { name: `Reason for ${NAMES[0]}` })).toBeFocused();
    expect((await stored()).decisions).toBe(0);
    await expectAccessible(page);
  });
}

test('a hiring owner granted only another job gets the 403 page, not the pack', async ({ page }) => {
  await signIn(page, { email: otherOwner });
  await page.goto(packPath);
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.getByText('Sara Al Qahtani')).toHaveCount(0);
  await expect(record(page)).toHaveCount(0);
});

for (const theme of themes) {
  test(`axe passes on the decision section with its errors shown (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPack(page, zaid);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(async () => {
      await record(page).click({ timeout: 1000 });
      await expect(page.getByText('Choose a decision for Sara Al Qahtani')).toBeVisible({ timeout: 500 });
    }).toPass();
    await expectAccessible(page);
  });
}

test('Scenarios: Record decisions, Every candidate needs a choice, No candidate is contacted, by keyboard', async ({
  page,
}) => {
  const before = await stored();
  expect(before.decisions).toBe(0);
  await openPack(page, zaid);
  await expect(page.getByText(/^You record the decision for this job\./)).toBeVisible();
  // Nothing is chosen for anyone at first: Credalent's recommendation decides nothing.
  for (const name of NAMES)
    for (const radio of await group(page, name).getByRole('radio').all()) await expect(radio).not.toBeChecked();
  // Space chooses the focused option; arrow keys would move within the group.
  for (const name of NAMES.slice(0, 2)) {
    const advance = group(page, name).getByRole('radio', { name: 'Advance to Round 2' });
    await expect(async () => {
      await advance.focus();
      await page.keyboard.press('Space');
      await expect(advance).toBeChecked({ timeout: 250 });
    }).toPass();
  }
  await record(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText('Choose a decision for Huda Al Mansoori')).toBeVisible();
  await expect(page.getByRole('region', { name: /^Preview/ })).toHaveCount(0);
  expect((await stored()).decisions).toBe(0);

  const huda = group(page, 'Huda Al Mansoori').getByRole('radio', { name: 'Advance to Round 2' });
  await huda.focus();
  await page.keyboard.press('Space');
  await expect(huda).toBeChecked();
  await record(page).focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: 'Preview: record 3 decisions' });
  await expect(preview.getByText('Advance to Round 2. The stage becomes Round 2 shortlist.')).toHaveCount(3);
  await expect(preview).toContainText('Nothing changes until you confirm.');
  // AIV-P1-272, by keyboard. Focus moved into the preview, to the optional starting reason; each candidate has their
  // own reason field, and none shows an error on opening (AIV-P1-172 "Give a reason waits for the person").
  const starting = preview.getByRole('textbox', { name: 'Starting reason for everyone (optional)' });
  const reason = (name: string) => preview.getByRole('textbox', { name: `Reason for ${name}` });
  const copy = preview.getByRole('button', { name: 'Copy to each reason' });
  const confirm = preview.getByRole('button', { name: 'Record 3 decisions' });
  await expect(starting).toBeFocused();
  await expect(preview.getByRole('alert')).toHaveCount(0);
  // Scenario: A starting reason is copied only into empty fields, and only on request.
  await page.keyboard.type(WHY);
  for (const name of NAMES) await expect(reason(name)).toHaveValue('');
  // Tab order: the starting reason, "Copy to each reason", then each reason in pack order, then Confirm.
  await page.keyboard.press('Tab');
  await expect(copy).toBeFocused();
  for (const name of NAMES) {
    await page.keyboard.press('Tab');
    await expect(reason(name)).toBeFocused();
  }
  await page.keyboard.type(HUDA_WHY);
  // Scenario: Every candidate needs a reason before anything is recorded.
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(preview.getByRole('alert')).toHaveText([
    'Give a reason for Sara Al Qahtani',
    'Give a reason for Arjun Menon',
  ]);
  await expect(reason('Sara Al Qahtani')).toBeFocused();
  expect((await stored()).decisions).toBe(0);
  await expectAccessible(page);
  await page.keyboard.press('Shift+Tab');
  await expect(copy).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(reason('Sara Al Qahtani')).toHaveValue(WHY);
  await expect(reason('Arjun Menon')).toHaveValue(WHY);
  await expect(reason('Huda Al Mansoori')).toHaveValue(HUDA_WHY);
  await expect(preview.getByRole('alert')).toHaveCount(0);
  // Each reason stays editable: Arjun's is replaced with his own.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(reason('Arjun Menon')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type(ARJUN_WHY);
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(confirm).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByRole('status').filter({ hasText: 'Decisions recorded by you' })).toHaveText(
    /^Decisions recorded by you on \d{1,2} [A-Z][a-z]{2} \d{4} and added to the audit trail\. Schedule Round 2 interviews$/,
  );
  await expect(page.getByRole('link', { name: 'Schedule Round 2 interviews' })).toBeVisible();
  // Three decisions, each audited; no email or message to any candidate.
  expect(await stored()).toEqual({ ...before, decisions: 3, audited: 3 });
  // Scenario: Each decision is audited with its own reason.
  expect(await auditedReasons()).toEqual([WHY, ARJUN_WHY, HUDA_WHY].toSorted());
  // Scenario: Reasons never leave the audit trail: none in the URL, the browser's storage or the page read again.
  expect(page.url()).not.toContain('reason');
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]))).not.toMatch(
    /evidence|reason/i,
  );
  await page.reload();
  for (const why of [WHY, ARJUN_WHY, HUDA_WHY]) await expect(page.getByText(why)).toHaveCount(0);
});

test('Scenario: Already decided: the hiring owner reviews them read-only, with the recruiter who recorded them and when', async ({
  page,
}) => {
  await openPack(page, owner);
  const name = zaid.slice(0, zaid.indexOf('@'));
  await expect(
    page.getByText(new RegExp(`^Decisions recorded by ${name.replace('+', '\\+')} on \\d{1,2} [A-Z][a-z]{2} \\d{4}`)),
  ).toBeVisible();
  for (const person of NAMES) {
    const advance = group(page, person).getByRole('radio', { name: 'Advance to Round 2' });
    await expect(advance).toBeChecked();
    await expect(advance).toBeDisabled();
  }
  await expect(record(page)).toHaveCount(0);
});
