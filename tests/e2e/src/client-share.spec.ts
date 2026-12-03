import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace, type Db } from '@credalent/db';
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
import { approvedWorkspace } from './workspaces.ts';

// AIV-P2-013, the J3 step "share with the client": the recruiter previews the client view, shares "Round 2 shortlist:
// Senior AI Engineer" with "CPO, Payments" after the email preview, then revokes; the client opens the link with no
// session and sees summaries and sources only. Its own workspace, so nothing another spec reads changes. Serial: the
// revoke comes after the open.
test.describe.configure({ mode: 'serial' });

const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
const DAY = 86_400_000;
let recruiter: string;
let creatorUserId: string;
let workspaceId: string;
let packId: string;
let packPath: string;

/** The modules as the app wires them, over `db`; `now` for a link made in the past. */
function modules(db: Db, now: () => Date = () => new Date()) {
  const audit = createAudit(db);
  const workspaces = createWorkspaces(db, audit);
  const jobs = createJobs(workspaces, audit);
  const applied = createCandidateJobResolver(jobs);
  const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
  return {
    audit,
    workspaces,
    jobs,
    assessment,
    intake: createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit),
    evidence: createEvidence(workspaces, audit, undefined, applied),
    decisions: createDecisions(workspaces, jobs, assessment, audit, now),
  };
}

/**
 * Another link at `at` to the view "Send link" stored, made through the decisions contract as the action makes it: its
 * token, which the email carries and this spec cannot read back from the sealed message.
 */
async function linkMadeAt(at: Date): Promise<string> {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const { workspaces, decisions } = modules(db, () => at);
    return await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, async (ctx) => {
      const [latest] = await ctx.tx.execute<{ view: Record<string, unknown> }>(
        sql`select view from decisions.pack_share order by shared_at desc limit 1`,
      );
      if (!latest) throw new Error('Nothing was shared yet.');
      const input = { packId, clientName: 'CPO, Payments', clientEmail: 'cpo.payments@example.com', view: latest.view };
      return (await decisions.sharePack(ctx, input)).token;
    });
  } finally {
    await db.$client.end();
  }
}

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `alex+share-${stamp}@example.com`;
  const made = await approvedWorkspace(recruiter, `Share ${stamp}`);
  workspaceId = made.workspaceId;
  creatorUserId = made.creatorUserId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const { workspaces, jobs, intake, evidence, assessment, decisions } = modules(db);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for sharing with a client.',
        synthetic: true,
      });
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
      ({ packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members,
      }));
      packPath = `/app/jobs/${job.id}/packs/${packId}`;
    });
  } finally {
    await db.$client.end();
  }
});

/** What sharing wrote in this spec's workspace. */
async function stored() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => {
      const n = async (query: ReturnType<typeof sql>) => Number((await tx.execute<{ n: number }>(query))[0]?.n);
      return {
        links: await n(sql`select count(*)::int as n from decisions.pack_share`),
        audited: await n(sql`select count(*)::int as n from audit.entry where action = 'pack.shared'`),
        emails: await n(sql`select count(*)::int as n from notifications.message where template = 'pack-shared'`),
      };
    });
  } finally {
    await db.$client.end();
  }
}

const shareUrl = (token: string) => `/share/${token}`;

async function openPack(page: Page) {
  await signIn(page, { email: recruiter });
  await page.goto(packPath);
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
}

test('Scenario: Preview before sharing: the page the client will see, marked "Preview"', async ({ page }) => {
  await openPack(page);
  await page.getByRole('link', { name: 'Preview the client view' }).click();
  await expect(page.getByText('Preview', { exact: true })).toBeVisible();
  await expect(page.getByText("You see summaries and sources, not candidates' raw files.")).toBeVisible();
});

test('Scenario: Send the link: the email preview reads "Not sent yet"; Send link queues one email and one audit entry', async ({
  page,
}) => {
  await openPack(page);
  const before = await stored();
  const dialog = page.getByRole('dialog', { name: 'Preview: share with the client' });
  await expect(async () => {
    await page.getByRole('button', { name: 'Share with client' }).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await dialog.getByRole('textbox', { name: 'Client name' }).fill('CPO, Payments');
  await dialog.getByRole('textbox', { name: 'Client email' }).fill('cpo.payments@example.com');
  await expect(dialog.getByText('Not sent yet')).toBeVisible();
  await expect(dialog.getByText(/The link works for 14 days/)).toBeVisible();
  for (const theme of themes) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    await expectAccessible(page);
  }
  await dialog.getByRole('button', { name: 'Send link' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/CPO, Payments · shared/)).toBeVisible();
  expect(await stored()).toEqual({
    links: before.links + 1,
    audited: before.audited + 1,
    emails: before.emails + 1,
  });
});

test('Scenario: Summaries and sources, not raw files: the client page carries no file link or contact detail', async ({
  browser,
}) => {
  const token = await linkMadeAt(new Date());
  // No session: a fresh context, as the client's browser.
  const context = await browser.newContext();
  const page = await context.newPage();
  const response = await page.goto(shareUrl(token));
  const body = (await response?.text()) ?? '';
  expect(body).not.toMatch(/blob\.core\.windows\.net|[?&]sig=|@example\.com/);
  await expect(page.getByText("You see summaries and sources, not candidates' raw files.")).toBeVisible();
  await expectAccessible(page);
  await context.close();
});

test('Scenario Outline: Invalid links: expired and unknown links show only why', async ({ browser }) => {
  const expired = await linkMadeAt(new Date(Date.now() - 15 * DAY));
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(shareUrl(expired));
  await expect(page.getByText('This link has expired. Ask your recruiter for a new one.')).toBeVisible();
  await expectAccessible(page);
  await page.goto(shareUrl('A'.repeat(43)));
  await expect(page.getByText('This link is not valid.')).toBeVisible();
  await context.close();
});

test('Scenario: Revoke: the next open reads "This link is no longer active."', async ({ page, browser }) => {
  const token = await linkMadeAt(new Date());
  await openPack(page);
  const revoke = page.getByRole('button', { name: 'Revoke link for CPO, Payments' });
  const count = await revoke.count();
  await revoke.first().click();
  await expect(revoke).toHaveCount(count - 1);
  // Revoke every live link the spec made, so the token above is revoked whichever row was first.
  while ((await revoke.count()) > 0) {
    const left = await revoke.count();
    await revoke.first().click();
    await expect(revoke).toHaveCount(left - 1);
  }
  const context = await browser.newContext();
  const client = await context.newPage();
  await client.goto(shareUrl(token));
  await expect(client.getByText('This link is no longer active. Ask your recruiter for a new one.')).toBeVisible();
  await context.close();
});
