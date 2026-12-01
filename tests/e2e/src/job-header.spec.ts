import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db/client';
import { withWorkspace } from '@credalent/db/with-workspace';
import { createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { expect, test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expectAccessible, themes } from './gallery.ts';
import { expectSharedHeader } from './pageHeader.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-011, AIV-P1-100: AP's workspace "Demo" (seed.ts). Senior AI Engineer has version 2 approved; Senior Product
// Designer has a draft. Other specs on this database add, assess and interview people, so counts take any number.
const AP = 'ap@example.com';

/** Opens a job from the Jobs list and returns its id. */
async function openJob(page: Page, title: string) {
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: title }).click();
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  await expectSharedHeader(page, title, 'Jobs');
  return /\/app\/jobs\/([0-9a-f-]+)\//.exec(page.url())?.[1] ?? '';
}

const stages = (page: Page) => page.getByRole('navigation', { name: 'Stages of this job' }).getByRole('link');

test("Scenario: Senior AI Engineer's stages", async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  await page.goto(`/app/jobs/${id}/candidates`);
  await expect(page.getByRole('navigation', { name: 'Breadcrumb' })).toHaveText('Jobs/Senior AI Engineer');
  // The count is assessment's (AIV-P1-099); other specs on this database may have assessed candidates, so any number.
  await expect(
    page.getByText(/^Engineering · DIFC, Dubai · Hiring owner: Head of Engineering · \d+ candidates? assessed$/),
  ).toBeVisible();
  await expect(page.getByText('Approved', { exact: true })).toBeVisible();
  // A done step says so to a screen reader ("Done", AIV-P1-172); other specs on this database may add applicants,
  // assess them, submit scorecards or build packs, so those lines take any count.
  await expect(stages(page)).toHaveText([
    'Job and scoring guideApproved, version 2Done',
    /^Bring in candidates(Not started|\d+ importedDone)$/,
    /^Evidence(Not started|\d+ assessedDone)$/,
    // The current stage carries its number: "Top 10 ready" once ten are assessed, "{n} ranked" below.
    /^4Ranking(Not started|\d ranked(Done)|Top 10 readyDone)$/,
    'CalibrateNot started',
    // Sara's Round 1 scorecard is in (seed.ts).
    /^Interviews\d+ scorecards? submittedDone$/,
    /^Decision(Not started|Shortlist readyDone)$/,
  ]);
  await expect(stages(page).nth(3)).toHaveAttribute('aria-current', 'page');
  await expect(stages(page).and(page.locator('[aria-current]'))).toHaveCount(1);
});

test('Scenario Outline: Each stage opens its page', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  for (const [stage, segment] of [
    ['Job and scoring guide', 'rubric'],
    ['Bring in candidates', 'import'],
    ['Evidence', 'evidence'],
    ['Ranking', 'candidates'],
    ['Calibrate', 'calibrate'],
    ['Interviews', 'interviews'],
    ['Decision', 'pack'],
  ]) {
    await stages(page)
      .filter({ hasText: new RegExp(`^\\d?${stage}`) })
      .click();
    await expect(page).toHaveURL(`/app/jobs/${id}/${segment}`);
    await expect(stages(page).and(page.locator('[aria-current="page"]'))).toHaveText(new RegExp(`^\\d${stage}`));
  }
});

test('Scenario: A stage that is not built yet says why it is empty', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  const response = await page.goto(`/app/jobs/${id}/calibrate`);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle('Senior AI Engineer: Calibrate · Credalent');
  await expect(stages(page).nth(4)).toHaveText('5CalibrateNot started');
  await expect(
    page.getByText(/^Not started\. Calibration comes once the ranking has candidates to compare\./),
  ).toBeVisible();
  // The job description is no longer a stage; the rubric page links to it, under that stage.
  await stages(page).first().click();
  await page.getByRole('link', { name: 'Job description', exact: true }).click();
  await expect(page).toHaveURL(`/app/jobs/${id}/description`);
  await expect(page).toHaveTitle('Senior AI Engineer: Job description · Credalent');
  await expect(stages(page).first()).toHaveAttribute('aria-current', 'page');
});

test('Scenario: A job waiting for approval', async ({ page }) => {
  await signIn(page, { email: AP });
  await openJob(page, 'Senior Product Designer');
  await expect(page.getByText('Draft, needs approval', { exact: true })).toBeVisible();
  // People can be brought in before approval (AIV-P1-101); seed.ts gives this job none.
  await expect(stages(page).nth(1)).toHaveText('Bring in candidatesNot started');
  await expect(stages(page).nth(2)).toHaveText('EvidenceStarts after scoring guide approval');
  await expect(stages(page).nth(3)).toHaveText('RankingStarts after scoring guide approval');
  await expect(stages(page).nth(4)).toHaveText('CalibrateStarts after scoring guide approval');
  // A stage not reached stays reachable and says why it is empty.
  await stages(page).nth(3).click();
  await expect(page).toHaveURL(/\/candidates$/);
  await expect(page.getByText('No ranking yet.', { exact: false })).toBeVisible();
});

// mutation check: aria-current set on every stage link -> this test failed (7 current links)
test('Scenario: The current stage is marked, and the stages are keyboard reachable', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior Product Designer');
  await expect(page).toHaveURL(`/app/jobs/${id}/rubric`);
  await expect(page.getByRole('link', { name: /^Job and scoring guide/ })).toHaveAttribute('aria-current', 'page');
  await expect(stages(page).and(page.locator('[aria-current]'))).toHaveCount(1);
  await stages(page).first().focus();
  await page.keyboard.press('Tab');
  await expect(stages(page).nth(1)).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(stages(page).nth(2)).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(`/app/jobs/${id}/candidates`);
  await expect(page.getByRole('link', { name: /^Ranking/ })).toHaveAttribute('aria-current', 'page');
});

test('Scenario: Unknown or other-workspace job', async ({ page, context }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  await context.clearCookies({ name: '__Host-credalent-session' });
  // Alex runs "Demo Hiring Co", another workspace.
  await signIn(page, { email: 'alex@example.com' });
  const response = await page.goto(`/app/jobs/${id}/rubric`);
  expect(response?.status()).toBe(404);
  await expect(page.getByText('This job does not exist or you do not have access.')).toBeVisible();
  expect((await page.goto('/app/jobs/not-a-job/rubric'))?.status()).toBe(404);
  // An interviewer, who sees only granted jobs, is refused instead.
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'rami@example.com' });
  expect((await page.goto(`/app/jobs/${id}/rubric`))?.status()).toBe(403);
});

for (const theme of themes) {
  test(`axe passes on the job header (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openJob(page, 'Senior AI Engineer');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // The title streams in after the heading; axe reads it (document-title), as in add-applicants.spec.ts.
    await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
    await expectAccessible(page);
  });
}

// AIV-P1-097: AP is the admin of "Demo". Confirming would change the shared seed, so this opens, checks and cancels;
// the change itself is proven against PostgreSQL in jobs.test.ts.
for (const theme of themes) {
  test(`Scenario: An admin opens "Change hiring owner" and nothing changes until they confirm (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    await openJob(page, 'Senior AI Engineer');
    await page.getByRole('button', { name: 'Change hiring owner' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change hiring owner' });
    await expect(dialog.getByText('Nothing changes until you confirm.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Confirm change' })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await expectAccessible(page);
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Change hiring owner' })).toBeFocused();
  });
}

// AIV-P1-165 Scenario: Assigning a hiring owner does not nag a solo recruiter. A fresh workspace of its own, so the
// seed's stay as they are; the job is added through the contract (no drafting needed for the header). That assigning
// sends no email is apps/web/src/server/notifications.test.ts and rubricEmails.test.ts.
test('Scenario: Assigning a hiring owner does not nag a solo recruiter', async ({ page }) => {
  const solo = `solo.owner.${Date.now()}@example.com`;
  const { workspaceId, creatorUserId } = await approvedWorkspace(solo, `Solo owner ${Date.now()}`);
  const db = createDb(databaseUrl, { max: 1 });
  let jobId = '';
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    const job = await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, (ctx) =>
      createJobs(workspaces, createAudit(db)).createJob(ctx, {
        title: 'Solo AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Solo AI Engineer, synthetic demo job.',
        hiringOwnerUserId: null,
        synthetic: true,
      }),
    );
    jobId = job.id;
    await signIn(page, { email: solo });
    await page.goto(`/app/jobs/${jobId}/description`);
    await expect(page.getByText(/Hiring owner: not assigned/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Assign one' })).toHaveCount(0);

    const owner = await syntheticUser(db, `owner.${Date.now()}@example.com`);
    await withWorkspace(db, workspaceId, (tx) =>
      tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status)
        values (${workspaceId}, ${owner}, 'hiring_owner', 'active')`),
    );
  } finally {
    await db.$client.end();
  }
  await page.reload();
  const assign = page.getByRole('button', { name: 'Assign one' });
  await expect(assign).toBeVisible();
  // An inline link under the meta line, not a full-width button.
  const header = await page.getByRole('heading', { level: 1, name: 'Solo AI Engineer' }).locator('..').boundingBox();
  expect((await assign.boundingBox())?.width ?? 0).toBeLessThan((header?.width ?? 0) / 2);
  await expectAccessible(page);
});

// AIV-P1-172 "Done steps are ticked", "Six cards share one height and alignment", "The current step looks the same on
// every job page". The tick is drawn by the circle and announced by the "Done" the link's text ends with.
test('Scenario: Done steps are ticked, announced as done', async ({ page }) => {
  await signIn(page, { email: AP });
  await openJob(page, 'Senior AI Engineer');
  const interviews = stages(page).nth(5);
  await expect(interviews).toHaveText(/^Interviews\d+ scorecards? submittedDone$/);
  await expect(interviews.locator('svg')).toHaveCount(1);
  await expect(stages(page).nth(0)).toHaveAccessibleName('Job and scoring guide Approved, version 2 Done');
});

test('Scenario: Seven cards share one height and alignment, labels whole at 1440 px and at 200 % zoom', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page, { email: AP });
  await openJob(page, 'Senior AI Engineer');
  const boxes = await Promise.all((await stages(page).all()).map((link) => link.boundingBox()));
  expect(boxes).toHaveLength(7);
  const [first] = boxes;
  for (const box of boxes) {
    // One row, one height, one top.
    expect(box?.height).toBeCloseTo(first?.height ?? 0, 0);
    expect(box?.y).toBeCloseTo(first?.y ?? 0, 0);
  }
  // Circles and labels start at the same height in every card.
  const tops = (selector: string) =>
    stages(page)
      .locator(selector)
      .evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().top)));
  expect(new Set(await tops(':scope > span:first-child')).size).toBe(1);
  expect(new Set(await tops(':scope > span:nth-child(2) > span:first-child')).size).toBe(1);
  // Whole, never cut: the label's text fits its own box.
  const label = page.getByText('Job and scoring guide', { exact: true });
  const fits = () => label.evaluate((el) => el.scrollWidth <= el.clientWidth && !el.textContent.includes('…'));
  expect(await fits()).toBe(true);
  // 200 % zoom: the same CSS width at half the viewport; every label still whole.
  await page.setViewportSize({ width: 720, height: 900 });
  const whole = await stages(page)
    .locator(':scope > span:nth-child(2) > span:first-child')
    .evaluateAll((els) => els.every((el) => el.scrollWidth <= el.clientWidth));
  expect(whole).toBe(true);
});

test('Scenario: The current step looks the same on every job page', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  // The header's button and the step never share words.
  await page.goto(`/app/jobs/${id}/candidates`);
  await expect(page.getByRole('button', { name: 'Add CVs' })).toBeVisible();
  await expect(stages(page).filter({ hasText: 'Add CVs' })).toHaveCount(0);
  // The current stage carries its number (AIV-P1-100); the job description sits under the first stage.
  const pages: [string, RegExp][] = [
    ['rubric', /^1Job and scoring guide/],
    ['description', /^1Job and scoring guide/],
    ['import', /^2Bring in candidates/],
    ['evidence', /^3Evidence/],
    ['candidates', /^4Ranking/],
    ['calibrate', /^5Calibrate/],
    ['interviews', /^6Interviews/],
    ['pack', /^7Decision/],
  ];
  const outline = async () =>
    stages(page)
      .and(page.locator('[aria-current="page"]'))
      .evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.borderTopColor, style.backgroundColor].join(' ');
      });
  let look = '';
  for (const [segment, name] of pages) {
    await page.goto(`/app/jobs/${id}/${segment}`);
    await expect(stages(page).and(page.locator('[aria-current="page"]'))).toHaveCount(1);
    await expect(stages(page).and(page.locator('[aria-current="page"]'))).toHaveText(name);
    look ||= await outline();
    expect(await outline()).toBe(look);
  }
  // A pack's own page is record-decisions.spec.ts, which has a pack of its own.
  // The keyboard reaches the steps in order.
  await stages(page).first().focus();
  for (let i = 1; i < 7; i++) {
    await page.keyboard.press('Tab');
    await expect(stages(page).nth(i)).toBeFocused();
  }
});
