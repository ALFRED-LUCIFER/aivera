import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace, type Db } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import type { ClientView } from '@credalent/decisions';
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

// AIV-P2-013, the J3 step "share with the client": the recruiter previews the client view, shares "Round 2 shortlist:
// Senior AI Engineer" with "CPO, Payments" after the email preview, then revokes; the client opens the link with no
// session and sees summaries and sources only. Its own workspace, so nothing another spec reads changes. Serial: the
// revoke comes after the open. AIV-P1-218: the job's hiring owner is offered first; once the recruiter records the
// decisions, the pack goes to two people and the link shows the decisions, with no reply form.
test.describe.configure({ mode: 'serial' });

const NAMES = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'];
const DAY = 86_400_000;
let recruiter: string;
let owner: string;
let creatorUserId: string;
let memberIds: string[] = [];
let workspaceName: string;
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
      const [latest] = await ctx.tx.execute<{ view: ClientView }>(
        sql`select view from decisions.pack_share order by shared_at desc limit 1`,
      );
      if (!latest) throw new Error('Nothing was shared yet.');
      const input = {
        packId,
        recipients: [{ name: 'CPO, Payments', email: 'cpo.payments@example.com', view: latest.view }],
      };
      const [link] = (await decisions.sharePack(ctx, input)).links;
      if (!link) throw new Error('No link was made.');
      return link.token;
    });
  } finally {
    await db.$client.end();
  }
}

test.beforeAll(async () => {
  const stamp = Date.now();
  recruiter = `alex+share-${stamp}@example.com`;
  owner = `hassan+share-${stamp}@example.com`;
  workspaceName = `Share ${stamp}`;
  const made = await approvedWorkspace(recruiter, workspaceName);
  workspaceId = made.workspaceId;
  creatorUserId = made.creatorUserId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const { workspaces, jobs, intake, evidence, assessment, decisions } = modules(db);
    const ownerId = await syntheticUser(db, owner);
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for sharing with a client.',
        synthetic: true,
        hiringOwnerUserId: ownerId,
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
      memberIds = members.map((m) => m.candidateId);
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
        messages: await n(
          sql`select count(*)::int as n from notifications.message where template <> 'client-responded'`,
        ),
        responded: await n(
          sql`select count(*)::int as n from notifications.message where template = 'client-responded'`,
        ),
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

test('Scenarios: The hiring owner is offered first, Send the link: one email and one audit entry per person', async ({
  page,
}) => {
  await openPack(page);
  const before = await stored();
  const dialog = page.getByRole('dialog', { name: 'Preview: share the pack' });
  await expect(async () => {
    await page.getByRole('button', { name: 'Share pack' }).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  const ownerName = owner.slice(0, owner.indexOf('@'));
  const first = dialog.getByRole('group').first();
  await expect(first).toHaveAccessibleName(`${ownerName}, hiring owner`);
  await expect(first.getByRole('textbox', { name: 'Email' })).toHaveValue(owner);
  await expect(dialog.getByText('Nothing changes until you confirm.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add another person' }).click();
  const second = dialog.getByRole('group', { name: 'Person 2' });
  await second.getByRole('textbox', { name: 'Name' }).fill('CPO, Payments');
  await second.getByRole('textbox', { name: 'Email' }).fill('cpo.payments@example.com');
  await expect(dialog.getByText(/^2 people get their own link by email/)).toBeVisible();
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
  await expect(page.getByText(new RegExp(`${ownerName.replace('+', '\\+')} · shared`))).toBeVisible();
  expect(await stored()).toEqual({
    links: before.links + 2,
    audited: before.audited + 2,
    emails: before.emails + 2,
    messages: before.messages + 2,
    responded: before.responded,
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
  // AIV-P1-269: the Simple mode page, from a link shared before answer-by dates: no "Answer by" line.
  await expect(page.getByText(/You see summaries and sources, not CV files\./)).toBeVisible();
  await expect(page.getByText(/^Answer by/)).toHaveCount(0);
  await expect(page.getByText('People decide, nobody is rejected automatically.', { exact: false })).toBeVisible();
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

// AIV-P2-014, the J3 step "client sends decisions"; AIV-P1-269: Interview, Not now or Question, a question with its text.
test('Scenarios: Every candidate needs an answer, a Question its text, sent once, by keyboard, with no candidate contacted', async ({
  browser,
}) => {
  const token = await linkMadeAt(new Date());
  const before = await stored();
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(shareUrl(token));
  const group = (name: string) => page.getByRole('radiogroup', { name: `Your answer for ${name}` });
  for (const name of NAMES) await expect(group(name).getByRole('radio')).toHaveCount(3);
  const send = page.getByRole('button', { name: 'Send my answers to your recruiter' });
  // Space chooses the focused option, repeated until the page has hydrated.
  const choose = async (name: string, choice: string) => {
    const radio = group(name).getByRole('radio', { name: choice });
    await expect(async () => {
      await radio.focus();
      await page.keyboard.press('Space');
      await expect(radio).toBeChecked({ timeout: 250 });
    }).toPass();
  };
  await choose('Sara Al Qahtani', 'Interview');
  // AIV-P1-282 Scenario: Choose Interview and join: "I'll join the interview" and a time that suits, for Sara only.
  const sara = page.getByRole('article').filter({ hasText: 'Sara Al Qahtani' });
  await sara.getByRole('checkbox', { name: "I'll join the interview" }).check();
  await sara.getByLabel('Date, time 1').fill('2026-12-09');
  await sara.getByLabel('From, time 1').fill('10:00');
  await sara.getByLabel('To, time 1').fill('12:00');
  await expectAccessible(page);
  await choose('Huda Al Mansoori', 'Interview');
  // Scenario: The fields are optional: Huda's Interview is sent with no join line.
  await send.click();
  await expect(page.getByRole('contentinfo').getByRole('alert')).toHaveText(
    '2 of 3 decided. Choose an answer for everyone before you send.',
  );
  // Keyboard: focus Arjun's group, arrow to Not now, then to Question, which asks for its text.
  await group('Arjun Menon').getByRole('radio', { name: 'Interview' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(group('Arjun Menon').getByRole('radio', { name: 'Not now' })).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(group('Arjun Menon').getByRole('radio', { name: 'Question' })).toBeChecked();
  await send.click();
  await expect(page.getByRole('contentinfo').getByRole('alert')).toHaveText(
    'Write your question, or choose another answer.',
  );
  expect((await stored()).responded).toBe(before.responded);
  await page.getByRole('textbox', { name: 'Your question about Arjun Menon' }).fill('Arjun: ask about on-call');
  await expect(page.getByText('3 of 3 decided')).toBeVisible();
  await send.click();
  await expect(page.getByText('Sent. Thank you, your recruiter will be in touch.')).toBeVisible();
  const after = await stored();
  // No message to any candidate; one email to the recruiter who shared the link (AIV-P2-015).
  expect(after.messages).toBe(before.messages);
  expect(after.responded).toBe(before.responded + 1);
  // Opened again: read-only.
  await page.reload();
  await expect(page.getByText('Sent. Thank you, your recruiter will be in touch.')).toBeVisible();
  await expect(group('Arjun Menon').getByRole('radio', { name: 'Question' })).toBeChecked();
  await expect(group('Arjun Menon').getByRole('radio', { name: 'Question' })).toBeDisabled();
  await expect(send).toHaveCount(0);
  await expect(sara.getByText('You will join the interview.')).toBeVisible();
  await expect(sara.getByText(/^Suits .*9.* 10:00–12:00 \(Asia\/Dubai\)$/)).toBeVisible();
  await expect(page.getByText('You will join the interview.')).toHaveCount(1);
  await context.close();
});

// AIV-P2-015, the J3 step "after the client sends, the recruiter sees the desk item".
test('Scenarios: Desk, and Pack shows the client view: the recruiter sees what the client chose', async ({ page }) => {
  await signIn(page, { email: recruiter });
  await page.goto('/app');
  await expect(page.getByText('Client decisions received: Senior AI Engineer')).toBeVisible();
  await expectAccessible(page);
  await page.getByRole('link', { name: 'Open pack: Senior AI Engineer' }).first().click();
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
  await expect(page.getByText('Client said: Interview').first()).toBeVisible();
  await expect(page.getByText('Client said: Question')).toBeVisible();
  await expect(page.getByText('Arjun: ask about on-call')).toBeVisible();
  // AIV-P1-282: "Huda Client will join · suits Tue 9 Dec 10:00–12:00 (Asia/Dubai)", for Sara only.
  await expect(page.getByText(/ will join · suits .*9.* 10:00–12:00 \(Asia\/Dubai\)$/)).toHaveCount(1);
});

test('Scenario: Accessible and usable on a phone: no horizontal scroll at 375 px, axe clean in light and dark', async ({
  browser,
}) => {
  const token = await linkMadeAt(new Date());
  for (const width of [1280, 375]) {
    // Reduced motion: the segments' 120 ms colour transition would otherwise be mid-way when the theme flips for axe.
    const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    await page.goto(shareUrl(token));
    await expect(page.getByRole('button', { name: 'Send my answers to your recruiter' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const theme of themes) {
      await page.evaluate((value) => {
        document.documentElement.dataset['theme'] = value;
      }, theme);
      await expectAccessible(page);
    }
    await context.close();
  }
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

// AIV-P1-218: after the recruiter records the decisions, the pack goes to two people, each by their own link.
test('Scenarios: Several recipients by keyboard, and the recipient sees the decisions, branded, with no reply form', async ({
  page,
  browser,
}) => {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const { workspaces, decisions } = modules(db);
    await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, (ctx) =>
      decisions.recordDecisions(ctx, {
        packId,
        decisions: memberIds.map((candidateId, i) => ({
          candidateId,
          decision: (['advance', 'hold', 'do_not_advance'] as const)[i] ?? 'hold',
          note: 'Strongest inspected evidence on the weighted competencies',
        })),
      }),
    );
  } finally {
    await db.$client.end();
  }
  await openPack(page);
  const before = await stored();
  const dialog = page.getByRole('dialog', { name: 'Preview: share the pack' });
  const share = page.getByRole('button', { name: 'Share pack' });
  await expect(async () => {
    await share.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  // Keyboard: to "Add another person", then the new row's fields.
  const add = dialog.getByRole('button', { name: 'Add another person' });
  await add.focus();
  await page.keyboard.press('Enter');
  const second = dialog.getByRole('group', { name: 'Person 2' });
  await second.getByRole('textbox', { name: 'Name' }).focus();
  await page.keyboard.type('Panel lead');
  await page.keyboard.press('Tab');
  await expect(second.getByRole('textbox', { name: 'Email' })).toBeFocused();
  await page.keyboard.type('panel.lead@example.com');
  for (const theme of themes) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    await expectAccessible(page);
  }
  await dialog.getByRole('button', { name: 'Send link' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText(/Panel lead · shared/)).toBeVisible();
  expect(await stored()).toMatchObject({
    links: before.links + 2,
    audited: before.audited + 2,
    emails: before.emails + 2,
  });

  // The recipient, signed out: the decisions with their summaries and sources, branded, and nothing to send. The tokens
  // just sent are sealed in their emails, so the link opened is another one to the same stored view (`linkMadeAt`).
  const token = await linkMadeAt(new Date());
  const context = await browser.newContext();
  const client = await context.newPage();
  const response = await client.goto(shareUrl(token));
  const body = (await response?.text()) ?? '';
  expect(body).not.toMatch(/blob\.core\.windows\.net|[?&]sig=|@example\.com|weighted competencies/);
  await expect(client.getByText('Powered by Credalent')).toBeVisible();
  await expect(client.getByRole('heading', { level: 1, name: workspaceName })).toBeVisible();
  // Each card's strengths, risks and cited sources come from the worker's summaries, which this app does not run: the
  // cards render them as PackPreview.test.tsx proves; here the decided view keeps the cards and the summaries line.
  await expect(client.getByText("You see summaries and sources, not candidates' raw files.")).toBeVisible();
  for (const decision of ['Decision: Advance to Round 2', 'Decision: Hold', 'Decision: Do not advance'])
    await expect(client.getByText(decision)).toBeVisible();
  await expect(client.getByRole('button', { name: /^Send my answers/ })).toHaveCount(0);
  await expect(client.getByRole('contentinfo')).toHaveCount(0);
  await expect(client.getByRole('radiogroup')).toHaveCount(0);
  for (const theme of themes) {
    await client.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
    }, theme);
    await expectAccessible(client);
  }
  await context.close();
});
