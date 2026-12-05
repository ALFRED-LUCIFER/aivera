import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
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
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-170, J2 step 6 and J4: an evidence request whose email was not delivered says so on the profile and waits on
// My desk to be sent again, only from its preview. A workspace of its own, whose creator is its admin: Sara Al
// Qahtani's request bounced yesterday and Arjun Menon's failed today. What the worker records on an
// EmailNotDelivered.v1 is hand-written here, as desk.spec.ts does for the follow-ups; the event path itself is proven on
// PostgreSQL (tests/integration notifications.test.ts, evidence-requests.test.ts). OUTBOUND is on, so "Send again"
// queues the email; nothing is delivered. Serial: the last test sends Sara's again.
test.describe.configure({ mode: 'serial' });

const SARA = 'Sara Al Qahtani';
const ARJUN = 'Arjun Menon';
const MESSAGE = 'Hi Sara,\n\nCould you share the evaluation set behind the Gulf Arabic results?';
let creator: string;
let workspaceId: string;
let jobId: string;
const people = new Map<string, { personId: string; requestId: string }>();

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
  creator = `ap+undelivered-${stamp}@example.com`;
  const made = await approvedWorkspace(creator, `Undelivered ${stamp}`);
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
    await workspaces.withWorkspace({ userId: made.creatorUserId }, workspaceId, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for undelivered evidence requests.',
        synthetic: true,
      });
      jobId = job.id;
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [competency('Python service engineering', 60), competency('Arabic evaluation', 40)],
      });
      await jobs.approveRubric(ctx, saved.id, saved.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      // Sara's bounced yesterday, Arjun's could not be delivered today.
      for (const [i, [name, failure, daysAgo]] of (
        [
          [SARA, 'bounced', 1],
          [ARJUN, 'failed', 0],
        ] as const
      ).entries()) {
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
              excerpt: 'built a Gulf Arabic evaluation set',
              excerptSpan: 'page 1',
              provenance: 'claim',
              strength: 'supporting',
              limit: 'Synthetic limit statement.',
              competencies: [{ jobId: job.id, competencyId: rubric.competencies[1]?.id ?? '', level: 4 }],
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
        const draft = await evidence.createDraftRequest(ctx, { candidateId: personId, jobId: job.id });
        const email = `${name.toLowerCase().replaceAll(' ', '.')}@example.com`;
        await ctx.tx.execute(sql`update candidates.person set emails = array[${email}] where id = ${personId}`);
        await ctx.tx.execute(sql`update evidence.request set status = 'sent', follow_up_max_count = 0,
            sent_at = now() - interval '2 days', message = ${name === SARA ? MESSAGE : 'Hi Arjun,'},
            email_message_id = ${crypto.randomUUID()}, delivery_failure = ${failure},
            delivery_failed_at = now() - make_interval(days => ${daysAgo}) where id = ${draft.id}`);
        await ctx.tx
          .execute(sql`insert into evidence.portal_token (workspace_id, request_id, token_hash, expires_at, created_at)
            values (${workspaceId}, ${draft.id}, ${crypto.randomUUID().replaceAll('-', '').repeat(2)}, now() + interval '28 days', now())`);
        people.set(name, { personId, requestId: draft.id });
      }
    });
  } finally {
    await db.$client.end();
  }
});

/** A request as stored, the emails it has queued, its last audit entry, and the candidate's stage and scores. */
const stored = async (name: string) => {
  const { requestId, personId } = people.get(name) ?? { requestId: '', personId: '' };
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const [row] = await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ status: string; failure: string | null; emails: number }>(sql`select r.status,
        r.delivery_failure as failure,
        (select count(*)::int from notifications.message m where m.caused_by = r.id) as emails
        from evidence.request r where r.id = ${requestId}`),
    );
    const held = await withWorkspace(db, workspaceId, async (tx) => ({
      stage: (
        await tx.execute<{ stage: string }>(
          sql`select stage from intake.application where person_id = ${personId} and job_id = ${jobId}`,
        )
      )[0]?.stage,
      scores: JSON.stringify([
        ...(await tx.execute(
          sql`select backed_score, upper_bound from assessment.result where candidate_id = ${personId} and job_id = ${jobId}`,
        )),
      ]),
    }));
    const entries = await createAudit(db).listFor(workspaceId, { type: 'evidence_request', id: requestId });
    return { ...row, last: entries.at(-1)?.action, held };
  } finally {
    await db.$client.end();
  }
};

async function signedIn(page: Page, theme: 'light' | 'dark', path: string) {
  await page.context().addCookies([{ name: 'theme', value: theme, url: test.info().project.use.baseURL ?? '' }]);
  await signIn(page, { email: creator });
  await page.goto(path);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

// AIV-P1-266: the action cards, where the requests not delivered stay (one card each).
const waitingOnYou = (page: Page) => page.getByRole('region', { name: 'What needs you today' });
const desk = /^Good (morning|afternoon|evening)$/;

for (const theme of themes)
  test(`Scenario: A bounced email marks the request "Not delivered" and My desk lists it, oldest first (${theme}, axe)`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const sara = people.get(SARA)?.personId ?? '';
    await signedIn(page, theme, `/app/candidates/${sara}?job=${jobId}`);
    await expect(page.getByRole('heading', { level: 1, name: SARA })).toBeVisible({ timeout: 30_000 });
    // Its icon and word, never colour alone, and why.
    await expect(page.getByText('Not delivered', { exact: true })).toBeVisible();
    await expect(page.getByText('Not delivered', { exact: true }).locator('svg')).toHaveCount(1);
    await expect(
      page.getByText('The email bounced. Check the address on record, then send it again from My desk.'),
    ).toBeVisible();
    await expectAccessible(page);

    await page.goto('/app');
    await expect(page.getByRole('heading', { level: 1, name: desk })).toBeVisible({ timeout: 15_000 });
    const rows = waitingOnYou(page).getByRole('listitem').filter({ hasText: 'Evidence request not delivered' });
    await expect(rows).toHaveText([
      `Evidence request not delivered: ${SARA}Senior AI Engineer. The email bounced.Send again`,
      `Evidence request not delivered: ${ARJUN}Senior AI Engineer. The email could not be delivered.Send again`,
    ]);
    // Both are counted in what needs her today, and neither is also "waiting on proof".
    await expect(page.getByText(/^\w+day \d{1,2} \w+\. \d+ things need you today\./)).toBeVisible();
    await expect(waitingOnYou(page).getByRole('listitem').filter({ hasText: 'waiting on proof' })).toHaveCount(0);
    await expectAccessible(page);
  });

test('Scenario: Sending again is previewed, cancelled by keyboard, then sent once on a double press', async ({
  page,
}) => {
  test.setTimeout(60_000);
  await signedIn(page, 'light', '/app');
  await expect(page.getByRole('heading', { level: 1, name: desk })).toBeVisible({ timeout: 15_000 });
  const sendAgain = waitingOnYou(page)
    .getByRole('listitem')
    .filter({ hasText: SARA })
    .getByRole('button', { name: 'Send again: evidence request for Senior AI Engineer' });
  await sendAgain.focus();
  await page.keyboard.press('Enter');
  const preview = page.getByRole('region', { name: `Send the evidence request to ${SARA} again` });
  await expect(preview).toContainText('For Senior AI Engineer');
  await expect(preview).toContainText('Could you share the evaluation set behind the Gulf Arabic results?');
  await expect(preview).toContainText('Nothing is sent until you confirm.');
  await expectAccessible(page);
  const before = await stored(SARA);
  expect(before).toMatchObject({ status: 'sent', failure: 'bounced', emails: 0 });

  // Scenario: Cancel by keyboard: nothing is queued and focus returns to "Send again".
  await preview.getByRole('button', { name: 'Send again', exact: true }).focus();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await expect(sendAgain).toBeFocused();
  expect(await stored(SARA)).toMatchObject({ emails: 0 });

  // Open again, and press the preview's "Send again" twice: one email (the preview's guard and the server's
  // compare-and-set on the recorded failure).
  await page.keyboard.press('Enter');
  const confirm = preview.getByRole('button', { name: 'Send again', exact: true });
  await confirm.focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'again' })).toHaveText(
    `Evidence request sent to ${SARA} again. Nothing else changed.`,
  );
  await expect(waitingOnYou(page).getByRole('listitem').filter({ hasText: SARA })).toHaveCount(0);
  await expect(waitingOnYou(page).getByRole('listitem').filter({ hasText: ARJUN })).toHaveCount(1);
  await expectAccessible(page);
  // Exactly one email, no longer "Not delivered", audited last; her stage and scores unchanged.
  expect(await stored(SARA)).toEqual({
    status: 'sent',
    failure: null,
    emails: 1,
    last: 'evidence_request.resent',
    held: before.held,
  });

  await page.goto(`/app/candidates/${people.get(SARA)?.personId ?? ''}?job=${jobId}`);
  await expect(page.getByRole('heading', { level: 1, name: SARA })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Not delivered', { exact: true })).toHaveCount(0);
});
