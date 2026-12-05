import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
import { createAssessment } from '@credalent/assessment/composition';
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
import { expectAccessible, primaryButtons, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P1-266, J4 "recruiter opens My desk" in Simple mode (board S.1). A Gulf Talent Partners agency workspace of its
// own, whose creator (Layla Haddad's role, as its admin) has Falcon Pay's QA Automation Engineer: Priya Nair, Daniel
// Novak and Hessa Al Mazrouei in the Interview bucket, Arjun Menon and Omar Al Suwaidi to verify first, Maria Santos a
// maybe, Youssef Aziz not assessed (7 CVs, the best 82), Arjun's and Omar's evidence requests unanswered for 2 days,
// and a shortlist pack not shared; and Dune Logistics' Staff Backend Engineer, nobody assessed. Faisal Client is a
// hiring owner granted only Dune's job; Noor Panel an interviewer granted none. The scores are hand-written into
// assessment.result, as tests/e2e/seed.ts writes them: the worker never runs in this harness. The rules and the board's
// exact figures (21 CVs, "Saturday 5 December", the greeting's hours) are unit tests in apps/web features/desk; the
// one-query, job-scoped ranking read is on PostgreSQL in tests/integration assessment.test.ts. Serial: the last test
// chooses the three for interview.
test.describe.configure({ mode: 'serial' });

let creator: string;
let creatorUserId: string;
let workspaceId: string;
let qaJob: string;
const faisal = `faisal+desk-${Date.now()}@example.com`;
const noor = `noor+desk-${Date.now()}@example.com`;
const applicationOf = new Map<string, string>();

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

// [name, proven level per competency (weights 50, 30, 20), verified level of the first]: backed 82, 78, 74 with over
// half verified (Interview); 70 and 64 with none verified (Verify first); 52 (Maybe); Youssef not assessed.
const CAST = [
  ['Priya Nair', [5, 4, 2], 5],
  ['Daniel Novak', [4, 5, 2], 4],
  ['Hessa Al Mazrouei', [5, 4, 0], 5],
  ['Arjun Menon', [5, 2, 2], 0],
  ['Omar Al Suwaidi', [4, 4, 0], 0],
  ['Maria Santos', [4, 2, 0], 0],
  ['Youssef Aziz', null, 0],
] as const;
const WEIGHTS = [50, 30, 20];
const INTERVIEW = ['Priya Nair', 'Daniel Novak', 'Hessa Al Mazrouei'];

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `layla+desk-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Gulf Talent Partners ${stamp}`);
  workspaceId = made.workspaceId;
  creatorUserId = made.creatorUserId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const faisalId = await syntheticUser(db, faisal);
    const noorId = await syntheticUser(db, noor);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, async (ctx) => {
      await workspaces.setWorkspaceType(ctx, 'agency');
      const falcon = await workspaces.addClient(ctx, 'Falcon Pay');
      const dune = await workspaces.addClient(ctx, 'Dune Logistics');
      const approvedJob = async (title: string, clientId: string) => {
        const job = await jobs.createJob(ctx, {
          title,
          jobType: 'qa_test_automation',
          description: `${title}, synthetic e2e job for My desk.`,
          clientId,
          synthetic: true,
        });
        const saved = await jobs.saveRubric(ctx, job.id, {
          successStatement: 'Ships reliable test suites.',
          competencies: [
            competency('Test automation design', 50),
            competency('CI pipelines', 30),
            competency('API testing', 20),
          ],
        });
        await jobs.approveRubric(ctx, saved.id, saved.revision);
        return job.id;
      };
      qaJob = await approvedJob('QA Automation Engineer', falcon.id);
      const backendJob = await approvedJob('Staff Backend Engineer', dune.id);
      await ctx.tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status) values
        (${workspaceId}, ${faisalId}, 'hiring_owner', 'active'), (${workspaceId}, ${noorId}, 'interviewer', 'active')`);
      await workspaces.grantJobAccess(ctx, { userId: faisalId, jobId: backendJob });

      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, qaJob);
      if (!rubric) throw new Error('The rubric was not approved.');
      const people = new Map<string, string>();
      for (const [i, [name]] of CAST.entries()) {
        const { personId, applicationId } = await receiveConfirmed(intake, ctx, {
          jobId: qaJob,
          person: {
            displayName: name,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        people.set(name, personId);
        applicationOf.set(name, applicationId);
      }
      // Out of the Inbox, so no "Triage new applications" card joins the three the board draws.
      await intake.moveFromInbox(ctx, { applicationIds: [...applicationOf.values()], to: 'assessing' });
      for (const [name, levels, verified] of CAST) {
        if (!levels) continue;
        const results = rubric.competencies.map((c, i) => {
          const level = levels[i] ?? 0;
          return {
            competencyId: c.id,
            weightPercent: WEIGHTS[i],
            levelNeeded: 3,
            mandatory: true,
            proven: level ? { level, itemIds: [crypto.randomUUID()] } : { level: 0, itemIds: [] },
            claimedLevel: level,
            claimItemIds: [],
            verifiedLevel: i === 0 ? verified : 0,
          };
        });
        const backed = results.reduce((sum, c) => sum + (c.weightPercent ?? 0) * c.proven.level, 0) / 5;
        await ctx.tx.execute(sql`insert into assessment.result (id, workspace_id, candidate_id, job_id,
            rubric_version_id, backed_score, upper_bound, meets_need, competency_count, missing_critical, confidence,
            competencies, assessed_at)
          values (${crypto.randomUUID()}, ${workspaceId}, ${people.get(name)}, ${qaJob}, ${rubric.id}, ${backed},
            ${backed}, ${levels.filter((l) => l >= 3).length}, 3, '[]'::jsonb, 'Medium', ${JSON.stringify(results)}::jsonb,
            now())`);
      }
      // Arjun's and Omar's requests went out 2 days ago, unanswered. No contract records a sent request without the
      // email worker, so they are hand-written, as tests/e2e/seed.ts writes Omar's.
      for (const name of ['Arjun Menon', 'Omar Al Suwaidi'])
        await ctx.tx.execute(sql`insert into evidence.request (id, workspace_id, candidate_id, job_id, requested_by,
            message, status, sent_at, created_at)
          values (${crypto.randomUUID()}, ${workspaceId}, ${people.get(name)}, ${qaJob}, ${creatorUserId},
            'Synthetic evidence request.', 'sent', now() - interval '2 days', now() - interval '2 days')`);
      // A shortlist ready and not shared with Falcon Pay.
      await decisions.createPack(ctx, {
        reason: 'Shortlist for Falcon Pay',
        jobId: qaJob,
        name: 'Shortlist',
        members: [{ candidateId: people.get('Priya Nair') ?? '' }],
      });
    });
  } finally {
    await db.$client.end();
  }
});

async function openDesk(page: Page, theme: 'light' | 'dark', email = creator) {
  await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
  await signIn(page, { email });
  await page.goto('/app');
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

const actionCards = (page: Page) => page.getByRole('region', { name: 'What needs you today' }).getByRole('listitem');
const jobCard = (page: Page, title: string) =>
  page
    .getByRole('region', { name: 'Your jobs' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('heading', { level: 3, name: title }) });

for (const theme of themes)
  test(`Scenario: The greeting, the things that need her and her jobs (${theme}, axe)`, async ({ page }) => {
    await openDesk(page, theme);
    await expect(
      page.getByText(/^\w+day \d{1,2} \w+\. 3 things need you today\. Everything else is moving on its own\.$/),
    ).toBeVisible();
    await expect(actionCards(page)).toHaveText([
      '3ready to interviewQA Automation EngineerInvite all 3',
      '2waiting on proofRequested 2 days agoSend a reminder',
      '1shortlist to sendFalcon Pay is waitingSend shortlist',
    ]);
    const qa = jobCard(page, 'QA Automation Engineer');
    await expect(qa.getByRole('img', { name: '82% best' })).toBeVisible();
    await expect(qa).toContainText('Falcon Pay · 7 CVs');
    await expect(qa).toContainText('3 to interview · 2 to verify');
    // Each bucket says its name and count in words, never colour alone.
    await expect(
      qa.getByRole('img', {
        name: 'Suggestions across 6 candidates: Interview 3, Verify first 2, Maybe 1, Needs more evidence 0',
      }),
    ).toBeVisible();
    await expect(qa.getByRole('link', { name: 'Send shortlist: QA Automation Engineer' })).toBeVisible();
    const backend = jobCard(page, 'Staff Backend Engineer');
    await expect(backend).toContainText('No one assessed yet');
    await expect(backend).toContainText('Dune Logistics · 0 CVs');
    await expect(backend.getByRole('link', { name: 'Add CVs: Staff Backend Engineer' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Suggestions' })).toHaveText(
      /Interview.*Verify first.*Maybe.*Needs more evidence/,
    );
    await expect(primaryButtons(page)).toHaveText(['Add CVs']);
    await expectAccessible(page);
  });

test('Scenario: Every action is reachable by keyboard in reading order, with a visible focus ring', async ({
  page,
}) => {
  await openDesk(page, 'light');
  const wanted = [
    'Invite all 3: QA Automation Engineer',
    'Send a reminder: QA Automation Engineer',
    'Send shortlist: QA Automation Engineer',
    // The job cards, in the jobs' order.
    'Send shortlist: QA Automation Engineer',
    'Add CVs: Staff Backend Engineer',
  ];
  const reached: string[] = [];
  await page.getByRole('heading', { level: 1 }).click();
  for (let i = 0; i < 40 && reached.length < wanted.length; i++) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const el = document.activeElement;
      return el && el.closest('main')
        ? { name: el.getAttribute('aria-label') ?? '', ring: getComputedStyle(el).outlineStyle }
        : null;
    });
    if (focused && wanted.includes(focused.name)) {
      reached.push(focused.name);
      expect(focused.ring).not.toBe('none');
    }
  }
  expect(reached).toEqual(wanted);
});

test("Scenario: Faisal Client, granted only Dune's job, sees only Staff Backend Engineer", async ({ page }) => {
  await openDesk(page, 'light', faisal);
  await expect(jobCard(page, 'Staff Backend Engineer')).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText('QA Automation Engineer');
  await expect(page.getByRole('main')).not.toContainText('Falcon Pay');
  // A hiring owner adds no CVs and gets no invite, reminder or shortlist cards: the job's action only opens it.
  await expect(page.getByRole('link', { name: 'Open candidates: Staff Backend Engineer' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^(Add CVs|Send shortlist|Review top|Ask \d+ for proof)/ })).toHaveCount(
    0,
  );
  await expectAccessible(page);
});

test('Scenario: Noor Panel, granted no job, sees no job card and no candidate', async ({ page }) => {
  await openDesk(page, 'dark', noor);
  // An interviewer sees the candidates they interview, not a job's whole field: no "Your jobs" at all.
  await expect(page.getByRole('heading', { name: 'Your jobs' })).toHaveCount(0);
  await expect(page.getByText(/^\w+day \d{1,2} \w+\. Nothing needs you today\.$/)).toBeVisible();
  for (const [name] of CAST) await expect(page.getByRole('main')).not.toContainText(name);
  await expectAccessible(page);
});

/** The three's stages and their stage-change audit entries; and every email queued in the workspace. */
const chosen = async () => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const ids = INTERVIEW.map((name) => applicationOf.get(name) ?? '');
    return await withWorkspace(db, workspaceId, async (tx) => ({
      stages: (
        await tx.execute<{ stage: string }>(
          sql`select stage from intake.application where id in (${sql.join(ids, sql`, `)}) order by stage`,
        )
      ).map((r) => r.stage),
      audited: [
        ...(await tx.execute<{ actor: string; note: string }>(sql`select actor_id as actor, note from audit.entry
          where action = 'application.stage_changed' and note = 'First three from the desk'`)),
      ],
      emails: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.message`))[0]?.n,
    }));
  } finally {
    await db.$client.end();
  }
};

test('Scenario: "Invite all 3" is a preview first; nothing changes until she confirms with a reason (keyboard)', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await openDesk(page, 'light');
  const invite = page.getByRole('link', { name: 'Invite all 3: QA Automation Engineer' });
  await invite.focus();
  await page.keyboard.press('Enter');
  // The ranking page compiles on first open: slow on a cold dev server.
  const preview = page.getByRole('region', { name: 'Preview: 3 people chosen for interview' });
  await expect(preview).toBeVisible({ timeout: 30_000 });
  // The link is read once: the address drops it, so a reload does not reopen the preview.
  await expect(page).toHaveURL(new RegExp(`/app/jobs/${qaJob}/candidates`));
  await expect(page).not.toHaveURL(/invite=/);
  for (const name of INTERVIEW) await expect(preview).toContainText(name);
  await expect(preview).toContainText('Nothing changes until you confirm.');
  expect((await chosen()).stages).toEqual(['assessing', 'assessing', 'assessing']);

  await preview.getByRole('textbox', { name: 'Reason' }).fill('First three from the desk');
  await preview.getByRole('button', { name: 'Choose 3 for interview' }).click();
  await expect(page.getByText(/^3 people chosen for interview\./)).toBeVisible();
  const after = await chosen();
  expect(after.stages).toEqual(['interview', 'interview', 'interview']);
  // Each move audited with who and why; nobody contacted.
  expect(after.audited).toEqual(INTERVIEW.map(() => ({ actor: creatorUserId, note: 'First three from the desk' })));
  expect(after.emails).toBe(0);

  // Back on the desk, the three are chosen: the card is gone and the job's next action is still the shortlist.
  await page.goto('/app');
  await expect(actionCards(page).filter({ hasText: 'ready to interview' })).toHaveCount(0);
});
