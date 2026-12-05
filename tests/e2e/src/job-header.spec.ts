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
  // One line per step (AIV-P1-255): a short label, its count, and its state in words for a screen reader ("Done",
  // AIV-P1-172). Other specs on this database may add applicants, assess them, submit scorecards or build packs, so
  // those steps take any count.
  await expect(stages(page)).toHaveText([
    'Scoring guide Done',
    /^Candidates( Current| · \d+ Done)$/,
    /^Evidence( Current| · \d+ assessed Done)$/,
    // The current stage carries its number.
    /^4Ranking (Not started|Done)$/,
    // AIV-P1-279: Calibrate is blocked in the pilot.
    'Calibrate Blocked: not available in the pilot',
    // Sara's Round 1 scorecard is in and Daniel's and Priya's are to come (seed.ts): the step names the latest round.
    /^Round \d · \d+ submitted (Current|Done)$/,
    /^Decision (Not started|Current|Done)$/,
  ]);
  // The scoring guide's version is not a line in the step bar: the header's chip says its state.
  await expect(page.getByRole('navigation', { name: 'Stages of this job' })).not.toContainText(/version/i);
  await expect(stages(page).nth(3)).toHaveAttribute('aria-current', 'page');
  await expect(stages(page).and(page.locator('[aria-current]'))).toHaveCount(1);
});

test('Scenario Outline: Each stage opens its page', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  for (const [stage, segment] of [
    ['Scoring guide', 'rubric'],
    ['Candidates', 'import'],
    ['Evidence', 'evidence'],
    ['Ranking', 'candidates'],
    ['Calibrate', 'calibrate'],
    // AIV-P1-279: the Interviews step is named after the job's latest round.
    ['Round \\d', 'interviews'],
    ['Decision', 'pack'],
  ]) {
    await stages(page)
      .filter({ hasText: new RegExp(`^\\d?${stage}`) })
      .click();
    await expect(page).toHaveURL(`/app/jobs/${id}/${segment}`);
    await expect(stages(page).and(page.locator('[aria-current="page"]'))).toHaveText(new RegExp(`^\\d${stage}`));
  }
});

// AIV-P1-279 "Calibrate says it is not available and where to go instead": Senior AI Engineer has candidates assessed.
for (const theme of themes) {
  test(`Scenario: Calibrate says it is not available and where to go instead (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: AP });
    const id = await openJob(page, 'Senior AI Engineer');
    const response = await page.goto(`/app/jobs/${id}/calibrate`);
    expect(response?.status()).toBe(200);
    await expect(page).toHaveTitle('Senior AI Engineer: Calibrate · Credalent');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expect(stages(page).nth(4)).toHaveText('5Calibrate Blocked: not available in the pilot');
    await expect(
      page.getByText('Not available in the pilot: the ranking stands as assessed', { exact: true }),
    ).toBeVisible();
    // The Blocked marker: its icon and its word, never colour alone.
    const blocked = page.getByRole('main').getByText('Blocked', { exact: true });
    await expect(blocked).toBeVisible();
    await expect(blocked.locator('..').locator('svg')).toHaveCount(1);
    await expect(page.getByText('Calibration comes once the ranking has candidates to compare')).toHaveCount(0);
    await expectAccessible(page);
    // By keyboard: the way on is a link to the Interviews step.
    const goOn = page.getByRole('link', { name: 'Go to Interviews' });
    await expect(goOn).toHaveAttribute('href', `/app/jobs/${id}/interviews`);
    await goOn.focus();
    await page.keyboard.press('Enter');
    // The Interviews page compiles on its first visit under `next dev`.
    await expect(page).toHaveURL(`/app/jobs/${id}/interviews`, { timeout: 30_000 });
  });
}

test('Scenario: The job description sits under the first stage', async ({ page }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  await page.goto(`/app/jobs/${id}/calibrate`);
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
  // AIV-P1-255: the first step has no "Draft, version 1" line; a later step says why it waits in its accessible name,
  // and draws an empty ring (no tick, no number).
  await expect(stages(page).nth(0)).toHaveAccessibleName('Scoring guide Current');
  await expect(stages(page).nth(1)).toHaveAccessibleName('Candidates Not started');
  await expect(stages(page).nth(2)).toHaveAccessibleName('Evidence Starts after scoring guide approval');
  await expect(stages(page).nth(3)).toHaveAccessibleName('Ranking Starts after scoring guide approval');
  await expect(stages(page).nth(4)).toHaveAccessibleName('Calibrate Blocked: not available in the pilot');
  await expect(stages(page).nth(2).locator('[aria-hidden="true"]')).toHaveText('');
  await expect(stages(page).nth(2).locator('svg')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Stages of this job' })).not.toContainText(/version/i);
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
  await expect(page.getByRole('link', { name: /^Scoring guide/ })).toHaveAttribute('aria-current', 'page');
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

// AIV-P1-172 "Done steps are ticked" and "The current step looks the same on every job page" (its "Six cards share one
// height and alignment" became AIV-P1-255's one line per step, below). The tick is drawn by the circle and announced by the "Done" the link's text ends with.
test('Scenario: Done steps are ticked, announced as done', async ({ page }) => {
  await signIn(page, { email: AP });
  await openJob(page, 'Senior AI Engineer');
  const guide = stages(page).nth(0);
  await expect(guide).toHaveAccessibleName('Scoring guide Done');
  await expect(guide.locator('svg')).toHaveCount(1);
});

// AIV-P1-279 "A hiring owner sees the same stepper on a granted job": Head of Engineering owns Senior AI Engineer and
// is not granted Senior Product Manager, Payments (seed.ts).
test('Scenario: A hiring owner sees the same stepper on a granted job', async ({ page, context }) => {
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  // The states, not the counts, which other specs on this database may move between the two reads.
  const names = () =>
    stages(page)
      .locator('[data-state]')
      .evaluateAll((marks) => marks.map((m) => m.getAttribute('data-state')));
  const recruiterSees = await names();
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior Product Manager, Payments' }).click();
  await expect(page).toHaveURL(/\/app\/jobs\/[0-9a-f-]+\//);
  const ungranted = /\/app\/jobs\/([0-9a-f-]+)\//.exec(page.url())?.[1] ?? '';
  await context.clearCookies({ name: '__Host-credalent-session' });
  await signIn(page, { email: 'head.engineering@example.com', name: 'Head of Engineering' });
  await page.goto(`/app/jobs/${id}/candidates`);
  await expect(stages(page)).toHaveCount(7);
  expect(await names()).toEqual(recruiterSees);
  expect((await page.goto(`/app/jobs/${ungranted}/rubric`))?.status()).toBe(403);
});

// AIV-P1-255 "The step bar wraps whole steps at 200% zoom, without overlap". That the seven sit on one row at 1280 px
// is ranking-bands.spec.ts, whose job has fixed counts; this job's counts grow with the other specs.
test('Scenario: Every step is one line, 40 px tall, and whole steps wrap at 200% zoom without overlap', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signIn(page, { email: AP });
  const id = await openJob(page, 'Senior AI Engineer');
  await page.goto(`/app/jobs/${id}/candidates`);
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
  const rects = (target = stages(page)) =>
    target.evaluateAll((els) =>
      els.map((el) => {
        const { left, right, top, bottom, height } = el.getBoundingClientRect();
        // One line: the step's text is not broken, and nothing is cut off inside it.
        const whole = getComputedStyle(el).whiteSpace === 'nowrap' && el.scrollWidth <= el.clientWidth;
        return { left, right, top, bottom, height, whole };
      }),
    );
  const checkSteps = async () => {
    const steps = await rects();
    expect(steps).toHaveLength(7);
    for (const step of steps) expect(step).toMatchObject({ height: 40, whole: true });
    // No step overlaps another step or a button (the header's "Add CVs", "Edit job details", "Close job"…).
    // Within main: `next dev` floats its own badge over the page's corner.
    const others = (await rects(page.getByRole('main').getByRole('button'))).filter((b) => b.height > 0);
    for (const [i, a] of steps.entries())
      for (const b of [...steps.slice(i + 1), ...others])
        expect(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top).toBe(true);
    return new Set(steps.map((step) => step.top)).size;
  };
  await checkSteps();
  // 200% zoom of 1280 by 800: the same CSS pixels as a 640 by 400 window.
  await page.setViewportSize({ width: 640, height: 400 });
  expect(await checkSteps()).toBeGreaterThan(1);
  // Nothing is cut off, and the page does not scroll sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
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
    ['rubric', /^1Scoring guide/],
    ['description', /^1Scoring guide/],
    ['import', /^2Candidates/],
    ['evidence', /^3Evidence/],
    ['candidates', /^4Ranking/],
    ['calibrate', /^5Calibrate/],
    ['interviews', /^6Round \d/],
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
