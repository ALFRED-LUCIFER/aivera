import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Locator, Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-244 (J2 step 3): claims-only candidates rank in tied bands of the "up to" score, 10 points wide on this
// 8-competency guide, in the order they applied. Its own workspace: Ayesha Perera (admin) and a QA Automation Engineer
// job. Hessa, Hala and Maria have checked work (35, 25, 15 backed); Kristine (up to 47), Noura (41), Imran (49), Lukas
// (12) and Paolo (0) have CV claims only, and applied in that order after Paolo. No worker runs.
test.describe.configure({ mode: 'serial' });
test.use({ viewport: { width: 1280, height: 800 } });

const WEIGHTS = [35, 25, 15, 10, 5, 4, 3, 3];
/** [name, checked work or a CV claim, [competency index, level]], in application order. */
const CAST = [
  ['Paolo Garcia', 'claim', [[0, 0]]],
  ['Lukas Schmidt', 'claim', [[2, 4]]],
  [
    'Kristine Dela Cruz',
    'claim',
    [
      [0, 5],
      [2, 4],
    ],
  ],
  [
    'Noura Al Ketbi',
    'claim',
    [
      [0, 5],
      [3, 3],
    ],
  ],
  [
    'Imran Qureshi',
    'claim',
    [
      [0, 5],
      [3, 5],
      [5, 5],
    ],
  ],
  ['Hessa Al Mazrouei', 'work', [[0, 5]]],
  ['Hala Saleh', 'work', [[1, 5]]],
  ['Maria Santos', 'work', [[2, 5]]],
] as const;
const ORDER = [
  'Hessa Al Mazrouei',
  'Hala Saleh',
  'Maria Santos',
  'Kristine Dela Cruz',
  'Noura Al Ketbi',
  'Imran Qureshi',
  'Lukas Schmidt',
  'Paolo Garcia',
];
const RULE =
  'Candidates with only claims are grouped in bands of 10 points of the "up to" score: that is how far the score moved when the same CV was read again (measured 4 Dec 2026). Within a band, candidates are listed in the order they applied.';

let creator: string;
/** A hiring owner in the workspace granted no job. */
let owner: string;
let workspaceId: string;
let jobId: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `ayesha+bands-${stamp}@example.com`;
  owner = `hana+bands-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Bands ${stamp}`);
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
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'QA Automation Engineer',
        jobType: 'ai_llm_engineering',
        description: 'QA Automation Engineer, synthetic e2e job for the claims-only bands.',
        synthetic: true,
      });
      jobId = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable test suites.',
        competencies: WEIGHTS.map((weightPercent, i) => ({
          name: `Testing competency ${i + 1}`,
          evidenceExpected: `Evidence of testing competency ${i + 1}`,
          weightPercent,
          levelNeeded: 3,
          type: 'mandatory',
          origin: 'from_description',
        })),
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, made.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      for (const [i, [name, kind, links]] of CAST.entries()) {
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
        const competencies = links.map(([at, level]) => ({
          jobId: job.id,
          competencyId: rubric.competencies[at]?.id ?? '',
          level,
        }));
        await evidence.recordEvidence(ctx, {
          candidateId: personId,
          source:
            kind === 'work'
              ? {
                  kind: 'repository',
                  label: 'checkout-e2e',
                  url: 'https://code.credalent.example/candidate/checkout-e2e',
                  blobFileId: null,
                  capturedAt: new Date('2026-11-10T08:00:00.000Z'),
                  checkedAt: new Date('2026-11-12T08:00:00.000Z'),
                  checkMethod: 'Commit history',
                }
              : {
                  kind: 'cv',
                  label: 'CV',
                  url: null,
                  blobFileId: null,
                  capturedAt: new Date('2026-11-10T08:00:00.000Z'),
                  checkedAt: null,
                  checkMethod: null,
                },
          items: [
            kind === 'work'
              ? {
                  excerpt: 'authored 148 of 171 test cases',
                  excerptSpan: null,
                  provenance: 'corroborated',
                  strength: 'strong',
                  limit: 'Shows the tests, not how they were used.',
                  competencies,
                }
              : {
                  excerpt: 'built the regression suite for the checkout flow',
                  excerptSpan: 'page 1',
                  provenance: 'claim',
                  strength: 'supporting',
                  limit: 'A line in the CV; nothing to inspect yet.',
                  competencies,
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
      }
    });
    const ownerId = await syntheticUser(db, owner);
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status)
        values (${workspaceId}, ${ownerId}, 'hiring_owner', 'active')`),
    );
    await workspaces.switchWorkspace({ userId: ownerId }, workspaceId);
  } finally {
    await db.$client.end();
  }
});

const table = (page: Page) => page.getByRole('table', { name: 'Ranked candidates' });
const boxes = (page: Page) => table(page).getByRole('checkbox', { name: /^Select [A-Z]/ });
const row = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });
const band = (page: Page, range: string) =>
  table(page)
    .getByRole('rowgroup')
    .filter({ has: page.getByRole('rowheader', { name: `Claims only · up to ${range}` }) });

/** The candidates a set of row checkboxes names, in the displayed order. */
const named = (checkboxes: Locator) =>
  checkboxes.evaluateAll((els) =>
    els.map((el) => (el as HTMLInputElement).labels?.[0]?.textContent?.replace(/^Select /, '')),
  );

async function openRanking(page: Page, signedIn = false) {
  if (!signedIn) await signIn(page, { email: creator });
  await page.goto(`/app/jobs/${jobId}/candidates`);
  await expect(page).toHaveTitle('QA Automation Engineer: Ranking · Credalent', { timeout: 15_000 });
  await expect(boxes(page)).toHaveCount(7);
}

/** Audit entries, outbox emails and application stages of the workspace: what a ranking read must not change. */
async function writes() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => ({
      audited: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from audit.entry`))[0]?.n,
      emails: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.outbox`))[0]?.n,
      stages: (await tx.execute<{ stage: string }>(sql`select stage from intake.application order by id`)).map(
        (r) => r.stage,
      ),
    }));
  } finally {
    await db.$client.end();
  }
}

test('Scenarios: Claims-only candidates are grouped in bands of 10, in application order, below every backed candidate', async ({
  page,
}) => {
  await openRanking(page);
  expect(await named(band(page, '40–49').getByRole('checkbox'))).toEqual([
    'Kristine Dela Cruz',
    'Noura Al Ketbi',
    'Imran Qureshi',
  ]);
  expect(await named(band(page, '10–19').getByRole('checkbox'))).toEqual(['Lukas Schmidt']);
  // The first seven show; no band header sits above the backed candidates.
  expect(await named(boxes(page))).toEqual(ORDER.slice(0, 7));
  await expect(table(page).getByRole('rowgroup').nth(1).getByRole('rowheader')).toHaveCount(0);
  // The # column: each band shares its first position.
  for (const [name, rank] of [
    ['Hessa Al Mazrouei', '1'],
    ['Maria Santos', '3'],
    ['Kristine Dela Cruz', '4'],
    ['Noura Al Ketbi', '4'],
    ['Imran Qureshi', '4'],
    ['Lukas Schmidt', '7'],
  ] as const)
    await expect(row(page, name).getByRole('cell').nth(1)).toHaveText(rank);
  // Each row keeps its own score: a claim counts 0 (AGENTS.md 1.6).
  await expect(row(page, 'Kristine Dela Cruz')).toContainText('0 of 100');
  await expect(row(page, 'Kristine Dela Cruz')).toContainText('up to 47 if claims hold');
});

test('Scenario: The band width states its basis', async ({ page }) => {
  await openRanking(page);
  const rule = page.getByText(RULE);
  await expect(rule).toBeVisible();
  await expect(page.locator('p').filter({ hasText: RULE })).toContainText('Observed');
});

test('Scenario: Nobody is hidden, rejected or advanced by the bands', async ({ page }) => {
  // Signed in first, so the snapshot holds only what opening the ranking could write.
  await signIn(page, { email: creator });
  const before = await writes();
  await openRanking(page, true);
  await page.getByRole('button', { name: 'Show all 8' }).click();
  await expect(boxes(page)).toHaveCount(8);
  expect(await named(boxes(page))).toEqual(ORDER);
  expect(await named(band(page, '0–9').getByRole('checkbox'))).toEqual(['Paolo Garcia']);
  await expect(row(page, 'Paolo Garcia').getByRole('cell').nth(1)).toHaveText('8');
  await expect(page.getByText(/^8 of 8 assessed\./)).toBeVisible();
  // The address carries no band, score or name.
  expect(new URL(page.url()).pathname).toBe(`/app/jobs/${jobId}/candidates`);
  expect(new URL(page.url()).search).toBe('');
  expect(await writes()).toEqual(before);
});

test('Scenario: The keyboard path reaches each checkbox and name link in the displayed order', async ({ page }) => {
  await openRanking(page);
  await expect(async () => {
    await boxes(page).first().focus();
    await expect(boxes(page).first()).toBeFocused({ timeout: 500 });
  }).toPass();
  const reached = ['Select Hessa Al Mazrouei'];
  for (let i = 0; i < 80 && reached.length < 14; i++) {
    await page.keyboard.press('Tab');
    const name = await page.evaluate(() => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement) return el.labels?.[0]?.textContent ?? '';
      return el instanceof HTMLAnchorElement && el.closest('td') ? (el.textContent ?? '') : '';
    });
    if (name.startsWith('Select ') || ORDER.includes(name)) reached.push(name);
  }
  expect(reached).toEqual(ORDER.slice(0, 7).flatMap((name) => [`Select ${name}`, name]));
});

test('Scenario: A job-scoped member outside the job sees no band', async ({ page }) => {
  await signIn(page, { email: owner });
  const response = await page.goto(`/app/jobs/${jobId}/candidates`);
  expect(response?.status()).toBe(403);
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expect(page.getByRole('rowheader')).toHaveCount(0);
  // The response carries the copy catalogue (which names Hessa and Maria as samples), so it is checked for the others.
  expect(await response?.text()).not.toMatch(
    /Kristine Dela Cruz|Noura Al Ketbi|Imran Qureshi|Lukas Schmidt|Hala Saleh|Paolo Garcia/,
  );
});

// AIV-P1-257 "The counts and the score do not change": Kristine has CV claims only, on competencies 1 and 3 of 8.
// SAFETY: mutation check: `row.inspected === false` -> `false` in AgainstNeed.tsx -> this test failed (her rows read
// "3 short, claimed" and "3 short")
for (const theme of themes) {
  test(`Scenario: A claims-only candidate's rows read "Not inspected yet", never "short" (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openRanking(page);
    await row(page, 'Kristine Dela Cruz').getByRole('link', { name: 'Kristine Dela Cruz' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1, name: 'Kristine Dela Cruz' })).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    const needs = page.getByRole('region', { name: 'Against what the job needs' });
    await expect(
      needs.getByRole('heading', { level: 3, name: 'At the needed level on 0 of 8 competencies' }),
    ).toBeVisible();
    const rows = needs.getByRole('listitem').filter({ hasText: 'job needs 3' });
    await expect(rows).toHaveCount(8);
    await expect(rows.getByText('Not inspected yet · claimed', { exact: true })).toHaveCount(2);
    await expect(rows.getByText('Not inspected yet', { exact: true })).toHaveCount(6);
    await expect(needs.getByText(/short/)).toHaveCount(0);
    // Status is never colour alone: each chip carries its icon and words.
    await expect(rows.locator('svg[aria-hidden="true"]')).toHaveCount(8);
    // The score is untouched: a claim counts 0 (AGENTS.md 1.6).
    await expect(page.getByText(/^0 of 100 backed by evidence · up to 47 if /)).toBeVisible();
    // Her claimed competencies are collapsed with their state; the six with nothing cited say so.
    const cards = page.getByRole('article');
    await expect(cards.getByRole('button', { name: /^Show the evidence for Testing competency / })).toHaveCount(2);
    await expect(cards.getByText('No evidence is cited for this competency yet.')).toHaveCount(6);
    await expect(page.getByText('built the regression suite for the checkout flow')).toHaveCount(0);
    await expectAccessible(page);
  });
}

for (const theme of themes) {
  test(`Scenario: The bands are accessible (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openRanking(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // A screen reader announces the band as the header of its rows.
    const header = table(page).getByRole('rowheader', { name: 'Claims only · up to 40–49' });
    await expect(header).toHaveAttribute('scope', 'rowgroup');
    await expectAccessible(page);
  });
}
