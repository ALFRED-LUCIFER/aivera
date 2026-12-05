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

// AIV-P1-165, the pilot path on a fresh job: CVs only, so every evidence score is 0 (a claim counts zero, AGENTS.md 1.6),
// and no hiring owner: the admin records the decision directly (AIV-P1-217, the recruiter records). §9 "When every backed
// score is 0, one plain banner says so" and §13 "A decision can be recorded on the pilot path". Its own workspace, seeded
// through the contracts as record-decisions.spec.ts does. Serial: the recording test comes after the ones that need the
// pack undecided.
test.describe.configure({ mode: 'serial' });

/**
 * Each with one CV claim at this level, where the job needs level 3: Priya's and Daniel's claims reach the need (up to
 * 100, AIV-P1-271) and Maria's is one level short (up to 67).
 */
const CAST = [
  ['Maria Santos', 2],
  ['Priya Nair', 4],
  ['Daniel Novak', 5],
] as const;
const WHY = 'Strongest inspected evaluation work';
let admin: string;
let adminId: string;
let recruiter: string;
let workspaceId: string;
let rankingPath: string;
let packPath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  admin = `ayesha+fresh-${stamp}@example.com`;
  recruiter = `alex+fresh-${stamp}@example.com`;
  const made = await approvedWorkspace(admin, `Fresh ${stamp}`);
  workspaceId = made.workspaceId;
  adminId = made.creatorUserId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const recruiterId = await syntheticUser(db, recruiter);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    await workspaces.withWorkspace({ userId: adminId }, workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${workspaceId}, ${recruiterId}, 'recruiter', 'active')`,
      );
      // No hiring owner: the admin approves the scoring guide as its recruiter (ADR-014).
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job on the pilot path with CVs only.',
        synthetic: true,
      });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          {
            name: 'LLM evaluation',
            evidenceExpected: 'Evidence of evaluating LLM output',
            weightPercent: 100,
            levelNeeded: 3,
            type: 'mandatory',
            origin: 'from_description',
          },
        ],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      let daniel = '';
      for (const [i, [name, level]] of CAST.entries()) {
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
            kind: 'cv',
            label: 'CV',
            url: null,
            blobFileId: null,
            capturedAt: new Date('2026-11-10T08:00:00.000Z'),
            checkedAt: null,
            checkMethod: null,
          },
          items: [
            {
              excerpt: 'built the evaluation harness for the support assistant',
              excerptSpan: null,
              provenance: 'claim',
              strength: 'supporting',
              limit: 'A line in the CV; nothing to inspect yet.',
              competencies: [{ jobId: job.id, competencyId: rubric.competencies[0]?.id ?? '', level }],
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
        if (name === 'Daniel Novak') daniel = personId;
      }
      const { packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members: [{ candidateId: daniel }],
      });
      rankingPath = `/app/jobs/${job.id}/candidates`;
      packPath = `/app/jobs/${job.id}/packs/${packId}`;
    });
  } finally {
    await db.$client.end();
  }
});

/** The audit entries this path writes, and anything that could reach someone, in this spec's workspace. */
async function stored() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => ({
      decisions: (await tx.execute<{ decision: string }>(sql`select decision from decisions.decision`)).map(
        (row) => row.decision,
      ),
      audited: (
        await tx.execute<{ action: string; actor_id: string; note: string }>(
          sql`select action, actor_id, note from audit.entry
            where action in ('job.hiring_owner_changed', 'decision.recorded') order by occurred_at`,
        )
      ).map((row) => ({ action: row.action, actorId: row.actor_id, note: row.note })),
      emails: Number((await tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.outbox`))[0]?.n),
    }));
  } finally {
    await db.$client.end();
  }
}

const BANNER = 'No one has evidence backing a skill yet. They are grouped by what their CVs claim, which counts zero.';

async function openRanking(page: Page) {
  await signIn(page, { email: admin });
  await page.goto(rankingPath);
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  await expect(table.getByRole('checkbox', { name: /^Select [A-Z]/ })).toHaveCount(CAST.length);
  return table;
}

async function openPack(page: Page, email: string) {
  await signIn(page, { email });
  await page.goto(packPath);
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
}
const record = (page: Page) => page.getByRole('button', { name: 'Record decisions', exact: true });

// AIV-P1-267: the Add CVs step of the pilot path. All three CVs are assessed, so the page shows its done summary; every
// match is 0 (claims count zero), so all three need more evidence and no best match is named.
test('Scenario: The done summary counts the suggestions and decides nothing; "See the results" opens Results', async ({
  page,
}) => {
  await signIn(page, { email: admin });
  await page.goto(rankingPath.replace(/\/candidates$/, '/import'));
  await expect(page.getByText(/^Done\. 3 CVs in \d+ (minute|minutes|hour|hours|day|days)\.$/)).toBeVisible();
  await expect(page.getByRole('img', { name: 'Suggestions across 3 candidates' })).toBeVisible();
  for (const word of ['Interview 0', 'Verify first 0', 'Maybe 0', 'Needs more evidence 3'])
    await expect(page.getByText(word, { exact: true })).toBeVisible();
  await expect(page.getByText('No single best match yet')).toBeVisible();
  // The page contacts, moves and rejects nobody: its one action is to add more CVs.
  await expect(page.getByRole('main').getByRole('button', { name: 'Add more CVs' })).toBeVisible();
  await page.getByRole('link', { name: 'See the results' }).click();
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  // Nobody's stage changed: all three are still new applications.
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  for (const name of ['Priya Nair', 'Daniel Novak', 'Maria Santos'])
    await expect(table.getByRole('row').filter({ hasText: name })).toContainText(`${name}New`);
});

for (const theme of themes) {
  test(`axe passes on the done summary of Add CVs (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: admin });
    await page.goto(rankingPath.replace(/\/candidates$/, '/import'));
    await expect(page.getByText(/^Done\. 3 CVs/)).toBeVisible();
    await expectAccessible(page);
  });
}

// SAFETY: mutation check: filtered rows with evidence score 0 out of useRankingController's matching rows -> this test
// failed (0 of 3 rows listed)
test('Scenario: When every evidence score is 0, one plain banner says so, and every candidate stays visible', async ({
  page,
}) => {
  const table = await openRanking(page);
  await expect(page.getByText(BANNER, { exact: true })).toHaveCount(1);
  // AIV-P1-255: one line, "Not verified", its sentence and the "Observed" marker; the rest is behind the disclosure.
  const line = page.getByText(BANNER, { exact: true }).locator('..');
  await expect(line.getByText('Not verified', { exact: true })).toBeVisible();
  await expect(line.locator(':scope > :not(details)').filter({ hasText: /^Observed$/ })).toBeVisible();
  const order = page.getByText(
    'Grouped by the "up to" score, which rests on claims, in bands of 20 points, then by who applied first. Every candidate stays in the list.',
  );
  const rule = page.locator('p').filter({ hasText: 'Candidates with only claims are grouped in bands of 20 points' });
  const basis = page.getByText('Evidence scores and needed levels met are counted from inspected work.');
  for (const hidden of [order, rule, basis]) await expect(hidden).toBeHidden();
  // The order label states the rule actually used: claims, in bands of 20 points on a one-competency guide
  // (AIV-P1-244), under "How this is ordered", opened from the keyboard.
  await line.locator('summary').focus();
  await page.keyboard.press('Enter');
  for (const shown of [order, rule, basis]) await expect(shown).toBeVisible();
  await expect(rule).toContainText('Observed');
  // The basis sentence is there once: no line under the filters.
  await expect(basis).toHaveCount(1);
  // Every candidate listed, none disabled: Priya and Daniel (both up to 100) share the band 80–100, in the order they
  // applied, then Maria (67).
  const rows = table.getByRole('checkbox', { name: /^Select [A-Z]/ });
  for (const [i, name] of ['Priya Nair', 'Daniel Novak', 'Maria Santos'].entries()) {
    await expect(rows.nth(i)).toHaveAccessibleName(`Select ${name}`);
    await expect(rows.nth(i)).toBeEnabled();
  }
});

const NO_TOP = 'No top 3 yet: request evidence to separate them';
const NOTHING = 'Nothing to plot yet: no one has evidence backing a skill';

// AIV-P1-278: with nothing backed, every page points to asking for evidence. Before the AIV-P1-277 test below, which
// drafts requests: here nobody has one yet.
test('Scenarios: Request evidence is the next step on the profile and the Evidence tab; Add CVs stays', async ({
  page,
}) => {
  const before = await stored();
  const table = await openRanking(page);
  // Every competency of the approved guide is in the Missing-evidence filter (here, its one).
  await expect(page.getByRole('combobox', { name: 'Missing evidence' }).getByRole('option')).toHaveText([
    'Missing evidence: any',
    'Missing evidence: LLM evaluation',
  ]);
  await table.getByRole('link', { name: 'Priya Nair' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Priya Nair' })).toBeVisible();
  const summary = page.getByRole('region', { name: 'At a glance' });
  await expect(summary.locator('button.bg-action')).toHaveText(['Request evidence']);
  await expect(summary.getByRole('button', { name: 'Invite to interview' })).not.toHaveClass(/bg-action/);
  await expect(page.locator('main button.bg-action')).toHaveCount(1);
  // "Across your jobs" names no best fit at 0.
  await expect(page.getByText(/best fit/)).toHaveCount(0);
  // The preview opens from the keyboard and Cancel changes nothing.
  await summary.getByRole('button', { name: 'Request evidence' }).focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: 'Preview: evidence request to Priya Nair' });
  await expect(preview.getByText('Not sent yet')).toBeVisible();
  await preview.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview).toHaveCount(0);

  await page.goto(rankingPath.replace(/\/candidates$/, '/evidence'));
  await expect(page.getByRole('heading', { level: 2, name: 'Evidence by competency' })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Next: request evidence from 3 candidates with nothing backed' }),
  ).toBeVisible();
  await expect(page.getByText(/Calibrate/)).toHaveCount(0);
  // Priya's preview drafted her request ("Draft ready"); Daniel and Maria are not requested yet, never "Not needed".
  const rows = page.getByRole('table', { name: 'Evidence by competency, in ranking order' }).getByRole('row');
  for (const name of ['Daniel Novak', 'Maria Santos'])
    await expect(rows.filter({ hasText: name }).getByRole('cell').last()).toHaveText('Not requested yet');
  await expect(page.getByRole('button', { name: 'Add CVs' })).toBeVisible();
  expect(await stored()).toEqual(before);
});

// AIV-P1-277: CV-only candidates told apart honestly. Priya and Daniel (both up to 100) share the band 80–100, Maria
// (67) is alone in 60–79 on this one-competency guide (bands of 20).
test('Scenarios: Tied bands, no top 3 and the chart empty state; "Request evidence" previews and sends nothing', async ({
  page,
}) => {
  const before = await stored();
  const table = await openRanking(page);
  await expect(page.getByText(BANNER, { exact: true })).toBeVisible();
  const row = (name: string) => table.getByRole('row').filter({ hasText: name });
  for (const [name, rank, range] of [
    ['Priya Nair', 'Tied #1–2', '80–100'],
    ['Daniel Novak', 'Tied #1–2', '80–100'],
    ['Maria Santos', 'Claims only', '60–79'],
  ] as const) {
    await expect(row(name).getByRole('cell').nth(1)).toHaveText(rank);
    await expect(row(name)).toContainText(`0%up to ${range} if claims hold`);
  }
  await expect(page.getByText('All read against the one skill')).toBeVisible();
  const top = page.getByRole('region', { name: 'Your top 3' });
  await expect(top.getByText(NO_TOP, { exact: true })).toBeVisible();
  await expect(top.getByText(/^#1/)).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Match against proof' }).getByText(NOTHING)).toBeVisible();
  // By keyboard: the preview opens with the first candidates' drafts, and Cancel sends nothing.
  await top.getByRole('button', { name: 'Request evidence' }).focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: 'Preview: evidence requests to 3 people' });
  await expect(preview.getByText('Not sent yet')).toBeVisible();
  await preview.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(preview).toHaveCount(0);
  expect(await stored()).toEqual(before);
});

for (const theme of themes) {
  test(`axe passes on the ranking with the all-zero banner (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openRanking(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(page.getByText(BANNER, { exact: true })).toBeVisible();
    // AIV-P1-277: the empty top 3 and the chart's empty state are on the page axe checks.
    await expect(page.getByText(NO_TOP, { exact: true })).toBeVisible();
    await expect(page.getByText(NOTHING, { exact: true })).toBeVisible();
    await expectAccessible(page);
  });
}

// AIV-P1-217 "The Record decisions yourself offer is gone": on a job with no hiring owner a recruiter or an admin decides.
test('Scenario: The "Record decisions yourself" offer is gone: a recruiter sees the choices directly', async ({
  page,
}) => {
  await openPack(page, recruiter);
  await expect(page.getByText(/^You record the decision for this job\./)).toBeVisible();
  await expect(record(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Record decisions yourself' })).toHaveCount(0);
});

for (const theme of themes) {
  test(`axe passes on the decision section of a job with no hiring owner (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPack(page, admin);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(record(page)).toBeVisible();
    await expectAccessible(page);
  });
}

test('Scenario: A decision can be recorded on the pilot path, by keyboard, and nobody is contacted', async ({
  page,
}) => {
  const before = await stored();
  expect(before).toEqual({ decisions: [], audited: [], emails: 0 });
  await openPack(page, admin);
  // The decision is offered directly, with no "Record decisions yourself" first (AIV-P1-217).
  await expect(page.getByRole('button', { name: 'Record decisions yourself' })).toHaveCount(0);
  const advance = page
    .getByRole('radiogroup', { name: 'Your decision for Daniel Novak' })
    .getByRole('radio', { name: 'Advance to Round 2' });
  await expect(advance).toBeEnabled();
  await expect(async () => {
    await advance.focus();
    await page.keyboard.press('Space');
    await expect(advance).toBeChecked({ timeout: 250 });
  }).toPass();
  await record(page).focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: 'Preview: record 1 decision' });
  await expect(preview).toContainText('Nothing changes until you confirm.');
  // AIV-P1-272: past the optional starting reason and its copy button to the candidate's own reason.
  await expect(preview.getByRole('textbox', { name: /^Starting reason/ })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(preview.getByRole('textbox', { name: /^Reason for/ })).toBeFocused();
  await page.keyboard.type(WHY);
  await page.keyboard.press('Tab');
  await expect(preview.getByRole('button', { name: 'Record 1 decision' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Decisions recorded by you' })).toBeVisible();

  // Saved, audited with her as the actor and each reason, and no email queued for anyone.
  expect(await stored()).toEqual({
    decisions: ['advance'],
    audited: [{ action: 'decision.recorded', actorId: adminId, note: WHY }],
    emails: 0,
  });
});
