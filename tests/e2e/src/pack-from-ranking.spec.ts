import { createAiClient, fakeProvider, memoryTokenBudget, type AiClient } from '@credalent/ai';
import { createAssessment, readAssessmentAsSystem } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace, readPersonAsSystem } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createConsumer } from '@credalent/db/consumer';
import { createPackSummaryHandlers, PACK_SUMMARY_QUEUE } from '@credalent/decisions/composition';
import { createEvidence, readEvidenceForJobAsSystem } from '@credalent/evidence/composition';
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
import { css, expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P2-010, a step of J3: the recruiter builds a decision pack from the ranking, after a preview, and opens it. This
// spec has a workspace of its own, so a pack changes nothing another spec reads: a Senior AI Engineer job with an
// approved rubric, Sara Al Qahtani, Arjun Menon, Huda Al Mansoori and Daniel Novak assessed from real evidence at 55
// each (the formula's numbers, not the ticket's illustrative 68, 64 and 61), and Maria Santos not yet scored; and an
// interviewer granted the job, who may not see its packs. AIV-P1-116 adds the pack's preview as the hiring owner sees
// it, Sara's stored email and phone that it must leave out, and a hiring owner granted only another job, who is
// refused it. AIV-P2-011 adds each member's card text, written by the worker's summary job, which this spec runs itself
// (no worker runs here) with the fake model: a cited answer for Sara, Huda and Daniel, and for Arjun one citing a
// source he was never given, so his card is "Summary unavailable"; and a member of another workspace, who gets 404.
// AIV-P1-149 adds what the selection must survive (a server refresh that started before the tick, a reload, the
// filters) and must not survive (a confirmed bulk action). AIV-P1-165 section 13 makes the workspace an agency and the
// job its client Falcon Pay's ("Client: Falcon Pay", "Prepared for Falcon Pay"), and adds the Decision tab before any
// pack ("Go to ranking"), the top summary, numbered sources and the recommendation as the recruiter's.
// Serial: the later tests open the pack the first one builds.
test.describe.configure({ mode: 'serial' });

let creator: string;
let interviewer: string;
let otherOwner: string;
let outsider: string;
let owner: string;
let workspaceId: string;
let workspaceName: string;
let jobId: string;
let packPath: string;
/** Sara's and Arjun's application ids, as the ranking's URL carried them (AIV-P1-149). */
let twoSelected: string;
const ASSESSED = ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori', 'Daniel Novak'];
const SARA_EMAIL = 'sara.alqahtani@example.com';
const SARA_PHONE = '+971500000116';

const competency = (name: string, weightPercent: number, levelNeeded: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded,
  type: 'mandatory',
  origin: 'from_description',
});

test.beforeAll(async () => {
  const stamp = Date.now();
  creator = `alex+pack-${stamp}@example.com`;
  interviewer = `rami+pack-${stamp}@example.com`;
  otherOwner = `hana+pack-${stamp}@example.com`;
  outsider = `omar+pack-${stamp}@example.com`;
  owner = `faisal+pack-${stamp}@example.com`;
  await approvedWorkspace(outsider, `Elsewhere ${stamp}`);
  workspaceName = `Pack ${stamp}`;
  const made = await approvedWorkspace(creator, workspaceName);
  workspaceId = made.workspaceId;
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const interviewerId = await syntheticUser(db, interviewer);
    const otherOwnerId = await syntheticUser(db, otherOwner);
    const ownerId = await syntheticUser(db, owner);
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    const { approvedRubric } = createApprovedRubricReads();
    await workspaces.withWorkspace({ userId: made.creatorUserId }, made.workspaceId, async (ctx) => {
      await workspaces.setWorkspaceType(ctx, 'agency');
      const client = await workspaces.addClient(ctx, 'Falcon Pay');
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for building a decision pack.',
        clientId: client.id,
        synthetic: true,
      });
      jobId = job.id;
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${made.workspaceId}, ${interviewerId}, 'interviewer', 'active')`,
      );
      await workspaces.grantJobAccess(ctx, { userId: interviewerId, jobId: job.id });
      const other = await jobs.createJob(ctx, {
        title: 'Platform Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Platform Engineer, synthetic e2e job a hiring owner is granted instead.',
        synthetic: true,
      });
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${made.workspaceId}, ${otherOwnerId}, 'hiring_owner', 'active')`,
      );
      await workspaces.grantJobAccess(ctx, { userId: otherOwnerId, jobId: other.id });
      // AIV-P2-011: a hiring owner granted this job, who follows a card's source to the candidate's profile.
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${made.workspaceId}, ${ownerId}, 'hiring_owner', 'active')`,
      );
      await workspaces.grantJobAccess(ctx, { userId: ownerId, jobId: job.id });
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [
          competency('Python service engineering', 55, 4),
          competency('Retrieval and evaluation', 20, 3),
          competency('Cost and reliability', 25, 3),
        ],
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await approvedRubric(ctx.tx, made.workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const idOf = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';
      for (const [i, name] of [...ASSESSED, 'Maria Santos'].entries()) {
        const { personId } = await receiveConfirmed(intake, ctx, {
          jobId: job.id,
          person: {
            displayName: name,
            identifiers: [
              { type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') },
              // AIV-P1-116: Sara's contact details are stored, so the preview is shown to leave them out.
              ...(i === 0
                ? [
                    { type: 'email' as const, value: SARA_EMAIL },
                    { type: 'phone' as const, value: SARA_PHONE },
                  ]
                : []),
            ],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        if (!ASSESSED.includes(name)) continue;
        for (const [competencyName, level, kind] of [
          ['Python service engineering', 5, 'repository'],
          ['Retrieval and evaluation', 4, 'cv'],
        ] as const)
          await evidence.recordEvidence(ctx, {
            candidateId: personId,
            source: {
              kind,
              label: kind === 'cv' ? 'CV' : 'rag-service',
              url: kind === 'cv' ? null : 'https://code.credalent.example/candidate/rag-service',
              blobFileId: null,
              capturedAt: new Date('2026-11-10T08:00:00.000Z'),
              checkedAt: kind === 'cv' ? null : new Date('2026-11-12T08:00:00.000Z'),
              checkMethod: kind === 'cv' ? null : 'Commit history',
            },
            items: [
              {
                excerpt: kind === 'cv' ? 'raised answer accuracy from 71% to 88%' : 'authored 301 of 340 commits',
                excerptSpan: null,
                provenance: kind === 'cv' ? 'claim' : 'corroborated',
                strength: kind === 'cv' ? 'supporting' : 'strong',
                limit: kind === 'cv' ? 'A claim until a second source supports it.' : 'Shows the code, not its use.',
                competencies: [{ jobId: job.id, competencyId: idOf(competencyName), level }],
              },
            ],
            synthetic: true,
          });
        const snapshot = await assessment.assessCandidate(ctx, {
          candidateId: personId,
          jobId: job.id,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, personId, job.id),
        });
        if (snapshot.backedScore !== 55)
          throw new Error(`Expected an evidence score of 55, got ${snapshot.backedScore}.`);
      }
    });
  } finally {
    await db.$client.end();
  }
});

// The answer the fake model gives for each member: every figure quoted, the strength citing the repository (S2), a risk
// for each open gap (the CV claim, S3; Cost and reliability, the facts S1), and the recommendation the facts (S1).
const ANSWER = {
  strengths: [
    {
      text: 'The candidate authored 301 of 340 commits in rag-service.',
      citations: [{ sourceId: 'S2', quote: 'authored 301 of 340 commits' }],
    },
  ],
  risks: [
    {
      text: 'Retrieval and evaluation rests on a claim with nothing to inspect.',
      citations: [{ sourceId: 'S3', quote: 'raised answer accuracy from 71% to 88%' }],
    },
    {
      text: 'Cost and reliability has no evidence yet.',
      citations: [{ sourceId: 'S1', quote: 'Cost and reliability, mandatory, 25% of the weight' }],
    },
  ],
  round1: null,
  // The model says "advance"; the stored action is decided in code (AIV-P1-270): "hold", as Retrieval and evaluation and
  // Cost and reliability are mandatory and short of the need. The focus names one of them, or the answer is refused.
  recommendation: {
    action: 'advance',
    focus: 'Cost and reliability',
    citations: [{ sourceId: 'S1', quote: 'Work meets the need on competencies holding 55% of the weight' }],
  },
};

/** A fake model that gives `answer` to every request. */
const model = (answer: object) =>
  createAiClient({
    provider: fakeProvider({ completion: JSON.stringify(answer) }),
    budget: memoryTokenBudget(),
    sleep: async () => undefined,
  });

/**
 * Runs the worker's summary job (AIV-P2-011) on this workspace's pack events, as apps/backend/worker wires it, with the
 * fake model. The second member asked about (Arjun) gets an answer citing S9, a source he was never given.
 */
async function summarisePacks() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const valid = model(ANSWER);
    const invalid = model({
      ...ANSWER,
      strengths: [{ ...ANSWER.strengths[0], citations: [{ sourceId: 'S9', quote: 'authored 301 of 340 commits' }] }],
    });
    let asked = 0;
    const ai: Pick<AiClient, 'generateStructured'> = {
      generateStructured: (request) => (asked++ === 1 ? invalid : valid).generateStructured(request),
    };
    const consumer = createConsumer({
      db,
      queue: PACK_SUMMARY_QUEUE,
      now: () => new Date(),
      handlers: createPackSummaryHandlers({
        ai,
        ...createApprovedRubricReads(),
        snapshot: readAssessmentAsSystem,
        evidence: readEvidenceForJobAsSystem,
        identifiersOf: async (tx, workspace, candidateId) => {
          const person = await readPersonAsSystem(tx, workspace, candidateId);
          return person && { names: [person.displayName], emails: person.emails, phones: person.phones };
        },
        scheduler: { schedule: async () => '1', cancel: async () => undefined },
      }),
    });
    const events = await withWorkspace(db, workspaceId, (tx) =>
      tx.execute<{ id: string; type: string; payload: unknown; occurred_at: Date }>(
        sql`select id, type, payload, occurred_at from decisions.outbox
          where type in ('PackReady.v1', 'PackMembersAdded.v1') order by occurred_at, id`,
      ),
    );
    for (const e of events) {
      const settled: string[] = [];
      await consumer.handle({
        body: {
          id: e.id,
          type: e.type,
          workspaceId,
          payload: e.payload,
          occurredAt: new Date(e.occurred_at).toISOString(),
          correlationId: null,
        },
        deliveryCount: 1,
        complete: async () => void settled.push('complete'),
        abandon: async () => void settled.push('abandon'),
        deadLetter: async (reason) => void settled.push(reason),
      });
      expect(settled).toEqual(['complete']);
    }
  } finally {
    await db.$client.end();
  }
}

async function openRanking(page: Page) {
  await signIn(page, { email: creator });
  await page.goto('/app/jobs');
  await page.getByRole('link', { name: 'Senior AI Engineer' }).click();
  // The ranking's first server render after sign-in took over 5 s on a CI runner with two workers (run 45877523565,
  // passed on retry); its title comes with that render.
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent', { timeout: 15_000 });
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  // The rows have streamed in, so focus stays where it is put.
  await expect(table.getByRole('checkbox', { name: /^Select / })).toHaveCount(6);
  return table;
}
const bar = (page: Page) => page.getByRole('region', { name: 'Bulk actions' });
const preview = (page: Page) => page.getByRole('region', { name: /^Preview: / });
const row = (page: Page, name: string) =>
  page.getByRole('table', { name: 'Ranked candidates' }).getByRole('row').filter({ hasText: name });
// A click before the page hydrates is lost; check() does nothing once the box is ticked, so it is safe to repeat.
const tick = (page: Page, name: string) =>
  expect(() =>
    page
      .getByRole('table', { name: 'Ranked candidates' })
      .getByRole('checkbox', { name: `Select ${name}` })
      .check({ timeout: 1000 }),
  ).toPass();

// SAFETY: mutation check: dropped clearSelection() from usePackController's onConfirm -> this test failed (3 rows stayed checked)
// AIV-P1-165 section 13; AIV-P1-268: with no pack yet, the Decision tab is Simple mode's "Send the shortlist", whose
// first step lists the ranked candidates (send-shortlist.spec.ts proves the send).
test('Scenarios: With no pack yet the Decision tab starts the shortlist, and the job header names the client', async ({
  page,
}) => {
  await signIn(page, { email: creator });
  await page.goto(`/app/jobs/${jobId}/pack`);
  await expect(page.getByText('Client: Falcon Pay', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Send the shortlist to Falcon Pay' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Who goes in' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Earlier shortlists' })).toHaveCount(0);
  await expectAccessible(page);
});

test('Scenario: Preview, then add, by keyboard; then add to the existing pack', async ({ page }) => {
  const table = await openRanking(page);
  await table.getByRole('checkbox', { name: 'Select all 5 shown' }).focus();
  for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori']) {
    const box = table.getByRole('checkbox', { name: `Select ${name}` });
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(box).toBeFocused({ timeout: 250 });
    }).toPass();
    await page.keyboard.press('Space');
    await expect(box).toBeChecked();
  }
  await bar(page).getByRole('button', { name: 'Add to decision pack' }).focus();
  await page.keyboard.press('Enter');

  await expect(preview(page).getByRole('heading')).toHaveText('Preview: add 3 candidates to a decision pack');
  await expect(
    preview(page).getByRole('img', { name: /^55 of 100 backed by evidence · up to \d+ if claims hold$/ }),
  ).toHaveCount(3);
  await expect(preview(page)).toContainText('Nothing changes until you confirm.');
  await expect(row(page, 'Sara Al Qahtani')).not.toContainText('In shortlist pack');
  // Focus moved into the preview: Tab reaches the pack choice, its name, the reason (AIV-P1-165), then Confirm.
  await page.keyboard.press('Tab');
  await expect(preview(page).getByRole('radio', { name: 'New pack' })).toBeFocused();
  await expect(preview(page).getByRole('radio', { name: 'New pack' })).toBeChecked();
  await page.keyboard.press('Tab');
  await expect(preview(page).getByRole('textbox', { name: 'Pack name' })).toBeFocused();
  // AIV-P1-290: a new pack is named "{job title} shortlist" until edited.
  await expect(preview(page).getByRole('textbox', { name: 'Pack name' })).toHaveValue('Senior AI Engineer shortlist');
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('Round 2 shortlist');
  await page.keyboard.press('Tab');
  const reason = preview(page).getByRole('textbox', { name: 'Reason, recorded in the audit log' });
  await expect(reason).toBeFocused();
  await expect(reason).toHaveValue('Shortlist for the hiring decision');
  await page.keyboard.press('Tab');
  await expect(preview(page).getByRole('button', { name: 'Add 3 to the pack' })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(page.getByText('3 candidates added to Round 2 shortlist.')).toBeVisible();
  // The rows say so once the server refresh after Confirm has arrived.
  for (const name of ['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori'])
    await expect(row(page, name)).toContainText('In shortlist pack');
  // AIV-P1-149 Scenario: A confirmed bulk action clears the selection for good, the refresh included.
  await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
  await expect(page).toHaveURL((url) => !url.searchParams.has('selected'));
  // Candidates outside the pack stay visible, unchanged: Daniel at 55, Maria not yet scored.
  for (const name of ['Daniel Novak', 'Maria Santos']) {
    await expect(row(page, name)).toBeVisible();
    await expect(row(page, name)).not.toContainText('In shortlist pack');
  }
  await expect(
    row(page, 'Daniel Novak').getByRole('button', {
      name: /^55% match, Daniel Novak: 55 of 100 backed by evidence · up to \d+ if claims hold\. Show their skills$/,
    }),
  ).toBeVisible();
  await expect(row(page, 'Maria Santos')).toContainText('Not started: no CV was added');

  // Add to an existing pack: Daniel joins the undecided one, offered first. The new bulk action starts from him alone
  // ("Add 1"), never from the three just added (AGENTS.md 1.5).
  await tick(page, 'Daniel Novak');
  await expect(bar(page).getByRole('status')).toHaveText('1 selected');
  await bar(page).getByRole('button', { name: 'Add to decision pack' }).click();
  await expect(preview(page).getByRole('radio', { name: 'Round 2 shortlist (3 candidates)' })).toBeChecked();
  await preview(page).getByRole('button', { name: 'Add 1 to the pack' }).click();
  await expect(page.getByText('1 candidate added to Round 2 shortlist.')).toBeVisible();

  await page.getByRole('link', { name: 'Open the pack' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
  packPath = new URL(page.url()).pathname;
  await expect(
    page.getByText(/^Decision pack · prepared \d{1,2} [A-Z][a-z]{2} \d{4} · scoring guide version 1$/),
  ).toBeVisible();
  // AIV-P1-165: an agency's pack names the job's client.
  await expect(page.getByText('Prepared for Falcon Pay', { exact: true })).toBeVisible();
  for (const name of ASSESSED) await expect(page.getByRole('link', { name })).toHaveCount(1);
  // AIV-P1-139: who added each member and when, the three from the new pack and Daniel alike.
  const addedBy = `Added by ${creator.slice(0, creator.indexOf('@'))} on `;
  await expect(page.getByText(addedBy)).toHaveCount(4);
  await expect(page.getByText(/^Added by .+ on \d{1,2} [A-Z][a-z]{2} \d{4}$/)).toHaveCount(4);
  await expect(
    page.getByText(
      'Shared packs show evidence summaries and sources, not raw files. 1 other candidate stays in the ranking and can be added to a later pack.',
    ),
  ).toBeVisible();
  // AIV-P2-011 Scenario: Loading: until the worker has written them, each card says so, its score already shown.
  for (const name of ASSESSED) {
    const card = page.getByRole('region', { name });
    await expect(card.getByRole('status')).toHaveText('Preparing summary');
    await expect(
      card.getByRole('img', { name: /^55 of 100 backed by evidence · up to \d+ if claims hold$/ }),
    ).toBeVisible();
  }
  // The Decision stage is current on the pack's page, and its tab lists the pack. Scoped to the job's stages: the
  // sidebar has a "Decision packs" link too (AIV-P1-188).
  const decision = page
    .getByRole('navigation', { name: 'Stages of this job' })
    .getByRole('link', { name: /^Decision/ });
  await expect(decision).toHaveAttribute('aria-current', 'page');
  // AIV-P2-011: the Decision stage reports the undecided pack, as a tick read out as "Done" (AIV-P1-255).
  await expect(decision).toHaveAccessibleName('Decision Done');
  await decision.click();
  await page.getByRole('link', { name: 'Round 2 shortlist' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
  await page.getByRole('link', { name: 'Back to ranking' }).click();
  await expect(page).toHaveTitle('Senior AI Engineer: Ranking · Credalent');
});

// SAFETY: mutation check: DecisionPack passed hrefFor={undefined} -> this test failed (no "Source: rag-service" link)
test('AIV-P2-011 Scenarios: the role and its weights, a card citing its evidence by keyboard, the recommendation, and a rejected answer not shown', async ({
  page,
}) => {
  await summarisePacks();
  await signIn(page, { email: creator });
  await page.goto(packPath);
  // The role and its weights, from the pack's rubric version.
  await expect(page.getByRole('heading', { name: 'What the job needs' })).toBeVisible();
  await expect(page.getByText('Ships reliable AI features.')).toBeVisible();
  await expect(
    page.getByText('Python service engineering 55% · Retrieval and evaluation 20% · Cost and reliability 25%'),
  ).toBeVisible();
  const sara = page.getByRole('region', { name: 'Sara Al Qahtani' });
  await expect(
    sara.getByRole('img', { name: /^55 of 100 backed by evidence · up to \d+ if claims hold$/ }),
  ).toBeVisible();
  await expect(sara.getByRole('list', { name: 'Strengths shown by evidence' })).toContainText(
    'The candidate authored 301 of 340 commits in rag-service.',
  );
  await expect(sara.getByRole('list', { name: 'Outstanding risks' })).toContainText(
    'Retrieval and evaluation rests on a claim with nothing to inspect.',
  );
  // AIV-P1-165: an empty "Round 1 finding" is left out.
  await expect(sara.getByText('Round 1 finding')).toHaveCount(0);
  // Her CV's words are a claim: labelled so, never highlighted as cited evidence (AGENTS.md 1.6).
  const claim = sara.getByText('raised answer accuracy from 71% to 88%');
  await expect(claim).toBeVisible();
  await expect(sara.locator('mark').filter({ hasText: 'raised answer accuracy' })).toHaveCount(0);
  await expect(claim.locator('xpath=..')).toContainText('Claim, not yet shown in work');
  // AIV-P1-165: each sentence names its source by number, and each section lists its numbered sources.
  await expect(sara.getByRole('list', { name: 'Strengths shown by evidence' })).toContainText('rag-service. [1]');
  await expect(sara.getByRole('list', { name: 'Sources' })).toHaveText([
    '[1]Source: rag-service',
    /^\[1\]Claim, not yet shown in work ?Source: CV\[2\]Source: the assessment$/,
    '[1]Source: the assessment',
  ]);
  // AIV-P1-165: the recommendation is the recruiter's, marked "Prepared with Credalent".
  // AIV-P1-270: work meets the need on 55% of the weight, but two mandatory competencies are short of it, so the card
  // recommends holding and names the mandatory evidence to look into: what would lift it, never a rejection.
  await expect(sara.getByText('Your recommendation:')).toHaveText(
    'Your recommendation: hold, and look into Cost and reliability next [1]',
  );
  await expect(sara.getByText('Prepared with Credalent')).toBeVisible();
  // AIV-P1-165: the top summary, one line per person in the pack's order. Everyone here has 55 backed, so the line
  // says they are level (the order by evidence score is proven in pack.test.ts and loadPack.test.ts).
  const top = page.getByRole('region', { name: 'Summary' });
  await expect(top.getByRole('listitem')).toHaveText([
    /^Sara Al Qahtani · 55 of 100 backed by evidence · up to \d+ if claims holdHighest evidence score in this pack\.Strength: The candidate authored 301 of 340 commits in rag-service\. · Source: rag-serviceRisk: Retrieval and evaluation rests on a claim with nothing to inspect\. · Source: CV · Claim, not yet shown in work$/,
    /^Arjun Menon · 55 of 100 backed by evidence · up to \d+ if claims holdLevel with Sara Al Qahtani on evidence score\. Listed in the order they joined the pack\.Summary unavailable$/,
    /^Huda Al Mansoori · .*Level with Arjun Menon on evidence score\./,
    /^Daniel Novak · .*Level with Huda Al Mansoori on evidence score\./,
  ]);
  // No decision is chosen: the recommendation decides nothing, and the choices are the hiring owner's (AIV-P2-012).
  await expect(page.locator('[aria-pressed="true"], [aria-checked="true"], input:checked')).toHaveCount(0);
  // The answer citing a source outside Arjun's snapshot is not shown: the assessment's own strengths are.
  const arjun = page.getByRole('region', { name: 'Arjun Menon' });
  await expect(arjun.getByText('Summary unavailable')).toBeVisible();
  await expect(arjun.getByRole('list', { name: 'Strengths shown by evidence' }).getByRole('listitem')).toHaveText([
    /^Python service engineering/,
  ]);
  await expect(arjun.getByText('Your recommendation:')).toHaveCount(0);
  // Each sentence links to the evidence item it rests on: by keyboard, to the item on Sara's profile.
  const source = sara.getByRole('link', { name: 'Source: rag-service' });
  // From her name, the stop before her card's sources. From the top of the page Tab crosses the sidebar, the job's
  // stages and the pack's actions first, and toPass waits up to a second between tries: about 20 s of this test's 30 s,
  // and past them on a slow runner (run 45926230699, retried).
  await sara.getByRole('link', { name: 'Sara Al Qahtani' }).focus();
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(source).toBeFocused({ timeout: 250 });
  }).toPass();
  expect(await css(source, 'outline-style')).toBe('solid');
  await page.keyboard.press('Enter');
  // The profile's first render through a client-side navigation: `next dev` compiled it for over 5 s on a CI runner
  // (runs 45884971232 and 45887025808), and the URL changes only when that render arrives. Its heading comes with it.
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible({ timeout: 15_000 });
  await expect(page).toHaveURL(
    (url) => url.pathname.startsWith('/app/candidates/') && url.hash.startsWith('#evidence-'),
  );
});

// AGENTS.md 1.9: a card's source opens the candidate's profile; a hiring owner there sees summaries and sources only.
// This app has no storage account, so nobody gets a file link here: that a hiring owner never gets one while a recruiter
// does is proven in loadProfile.test.ts (a file-backed item; `seesFiles` forced true -> that test failed). Here: Sara's
// stored email and phone never show.
test('AIV-P2-011: a hiring owner following a source reaches the evidence, never a raw file or contact detail', async ({
  page,
}) => {
  await signIn(page, { email: owner });
  await page.goto(packPath);
  // A hiring owner may not list the agency's clients (`client.manage`), so the header and the pack name none.
  // SAFETY: mutation check: removed the role check from clientName -> this test failed (the workspaces module refuses
  // a hiring owner's read of the clients, so the pack was the 403 page)
  await expect(page.getByRole('region', { name: 'Sara Al Qahtani' })).toBeVisible();
  await expect(page.getByText('Falcon Pay')).toHaveCount(0);
  await page
    .getByRole('region', { name: 'Sara Al Qahtani' })
    .getByRole('link', { name: 'Source: rag-service' })
    .click();
  await expect(page).toHaveURL(
    (url) => url.pathname.startsWith('/app/candidates/') && url.hash.startsWith('#evidence-'),
  );
  await expect(page.getByRole('heading', { level: 1, name: 'Sara Al Qahtani' })).toBeVisible();
  await expect(page.locator('mark').filter({ hasText: 'authored 301 of 340 commits' }).first()).toBeVisible();
  // AIV-P1-146: the one competency resting on claims is named as the rubric writes it, with no list comma before it.
  await expect(
    page.getByText('One competency carrying 20% of the weight still rests on claims: Retrieval and evaluation.', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.getByText('Summary generated without AI')).toBeVisible();
  const text = await page.locator('body').innerText();
  expect(text).not.toContain(': , and');
  expect(text).not.toContain(SARA_EMAIL);
  expect(text.replace(/\D/g, '')).not.toContain(SARA_PHONE.slice(1));
  await expect(page.locator('a[href*="/files"], a[href^="mailto:"], a[href^="tel:"], a[download]')).toHaveCount(0);
});

test('AIV-P2-011 Scenario: Access: a member of another workspace who opens the pack URL gets 404', async ({ page }) => {
  await signIn(page, { email: outsider });
  expect((await page.goto(packPath))?.status()).toBe(404);
  await expect(page.getByText('Sara Al Qahtani')).toHaveCount(0);
});

for (const theme of themes) {
  test(`axe passes on the decision pack page (${theme})`, async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await signIn(page, { email: creator });
    await page.goto(`/app/jobs/${jobId}/pack`);
    await page.getByRole('link', { name: 'Round 2 shortlist' }).click();
    await expect(page.getByRole('heading', { level: 2, name: 'Round 2 shortlist: Senior AI Engineer' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
  });
}

test('an interviewer granted the job gets the 403 page on its Decision tab, not its packs', async ({ page }) => {
  await signIn(page, { email: interviewer });
  await page.goto(`/app/jobs/${jobId}/pack`);
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.getByText('Round 2 shortlist')).toHaveCount(0);
});

// AIV-P1-116: the pack as the hiring owner will see it, in the workspace's branding, inside Credalent only.
const shortlist = (page: Page) => page.getByRole('article', { name: 'Round 2 shortlist: Senior AI Engineer' });

async function openPreview(page: Page) {
  await signIn(page, { email: creator });
  await page.goto(packPath);
  const open = page.getByRole('link', { name: 'Preview the client view' });
  await open.focus();
  await page.keyboard.press('Enter');
  await expect(shortlist(page)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`${packPath}/preview`);
}

/** What leaving Credalent would write: a message to send and a stored file, in this spec's workspace. */
async function sentAndStored() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => ({
      messages: [...(await tx.execute(sql`select count(*)::int as n from notifications.message`))],
      files: [...(await tx.execute(sql`select count(*)::int as n from files.file`))],
    }));
  } finally {
    await db.$client.end();
  }
}

test('AIV-P1-116 Scenario: Open the preview, by keyboard: each person, score and basis, and the cited strengths, risks and recommendation', async ({
  page,
}) => {
  await openPreview(page);
  const view = shortlist(page);
  // Branding: the workspace's name and its mark (initials on the default accent: no logo is stored yet, AIV-P2-077).
  const header = view.locator('header');
  await expect(header).toContainText(workspaceName);
  await expect(header).toContainText(/^P\d/);
  await expect(header.getByText(/^Prepared \d{1,2} [A-Z][a-z]{2} \d{4} · Confidential$/)).toBeVisible();
  // AIV-P1-165: the agency's client, and the top summary above the cards.
  await expect(view.getByText('Prepared for Falcon Pay', { exact: true })).toBeVisible();
  await expect(view.getByRole('region', { name: 'Summary' }).getByRole('listitem')).toHaveCount(4);
  await expect(view.getByText('Powered by Credalent')).toBeVisible();
  await expect(view.getByText('Observed', { exact: true }).last()).toBeVisible();
  for (const name of ASSESSED) {
    const card = view.getByRole('region', { name });
    await expect(
      card.getByRole('img', { name: /^55 of 100 backed by evidence · up to \d+ if claims hold$/ }),
    ).toBeVisible();
    // AIV-P2-011: the pack's own cited text, stored when the member joined; Arjun's was rejected, so his levels show.
    if (name === 'Arjun Menon') {
      await expect(card.getByText('Summary unavailable')).toBeVisible();
      await expect(card.getByRole('list', { name: 'Proven by their work' }).getByRole('listitem')).toHaveText([
        /^Python service engineering/,
      ]);
      await expect(
        card.getByRole('list', { name: 'Still their word: test in the interview' }).getByRole('listitem'),
      ).toHaveText([/^Cost and reliability.*3 short$/, /^Retrieval and evaluation.*3 short, claimed$/]);
      continue;
    }
    await expect(card.getByRole('list', { name: 'Proven by their work' })).toContainText(
      'The candidate authored 301 of 340 commits in rag-service.',
    );
    await expect(card.getByRole('list', { name: 'Still their word: test in the interview' })).toContainText(
      'Retrieval and evaluation rests on a claim with nothing to inspect.',
    );
    await expect(card.locator('mark').filter({ hasText: 'authored 301 of 340 commits' })).toBeVisible();
    await expect(card.getByText('Source: rag-service')).toBeVisible();
    // AIV-P1-270, "A hiring owner sees the same recommendation": hold, naming the mandatory evidence to look into.
    await expect(card.getByText(`${workspaceName} recommends:`)).toHaveText(
      `${workspaceName} recommends: hold, and look into Cost and reliability next [1]`,
    );
    await expect(card.getByText('Prepared with Credalent')).toBeVisible();
  }
  // Maria Santos is not in the pack.
  await expect(view.getByRole('region', { name: 'Maria Santos' })).toHaveCount(0);
});

// SAFETY: mutation check: rendered "sara.alqahtani@example.com" under each name in PackPreview -> this test failed
test('AIV-P1-116 Scenarios: No private data is shown, and Nothing leaves Credalent', async ({ page }) => {
  const before = await sentAndStored();
  await openPreview(page);
  await expect(shortlist(page).getByRole('region', { name: 'Sara Al Qahtani' })).toBeVisible();
  const text = await page.locator('body').innerText();
  // Sara's stored email and phone, and any email or international phone number at all.
  expect(text).not.toContain(SARA_EMAIL);
  expect(text.replace(/\D/g, '')).not.toContain(SARA_PHONE.slice(1));
  expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
  expect(text).not.toMatch(/\+\d[\d\s().-]{7,}\d/);
  // No CV or evidence file, and no way to download, mail, send or share the pack.
  await expect(page.locator('a[href*="/files"], a[href^="mailto:"], a[href^="tel:"], a[download]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /download|send|share|export|copy|print|email/i })).toHaveCount(0);
  await expect(page.getByRole('link', { name: /download|send|share|export|copy|print|email/i })).toHaveCount(0);
  // Only the hiring owner's choices, disabled in this preview (AIV-P1-176).
  await expect(shortlist(page).getByRole('button', { disabled: false })).toHaveCount(0);
  await expect(shortlist(page).getByRole('link')).toHaveCount(0);
  expect(await sentAndStored()).toEqual(before);
});

// AIV-P1-165: the browser's own print of the preview is the hand-off. Light ink in either theme: the dark tokens are
// screen-only, so a printout from the dark theme is not pale text on paper.
for (const theme of themes) {
  test(`AIV-P1-165 Scenarios: The print view is a clean, safe hand-off, and Printing creates and sends nothing (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const before = await sentAndStored();
    await openPreview(page);
    const marks = await shortlist(page).locator('mark').count();
    const sources = await shortlist(page)
      .getByText(/^Source: /)
      .count();
    const sent: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'GET') sent.push(request.method());
    });
    let downloads = 0;
    page.on('download', () => downloads++);
    await page.emulateMedia({ media: 'print' });
    // The app, not the Next.js dev tools the e2e server shows.
    const app = page.locator('body > :not(nextjs-portal)');

    // No sidebar, top bar, job header, buttons or other controls.
    await expect(app.getByRole('navigation')).toHaveCount(0);
    await expect(app.getByRole('banner')).toHaveCount(0);
    await expect(app.getByRole('heading', { level: 1 })).toHaveCount(0);
    await expect(app.getByRole('button')).toHaveCount(0);
    await expect(app.getByRole('link')).toHaveCount(0);
    await expect(page.getByText('This is how the hiring owner will see this pack.', { exact: false })).toBeHidden();
    // The job, the date prepared and "Confidential", in ink.
    await expect(shortlist(page).getByText('Shortlist · Senior AI Engineer', { exact: true })).toBeVisible();
    const title = shortlist(page).getByRole('heading', { level: 2 });
    await expect(title).toHaveText('Who should you interview?');
    expect(await css(title, 'color')).toBe('rgb(27, 23, 32)');
    await expect(shortlist(page).getByText(/^Prepared \d{1,2} [A-Z][a-z]{2} \d{4} · Confidential$/)).toBeVisible();
    // The top summary and each card, with every citation and value-basis marker shown on screen.
    await expect(shortlist(page).getByText(/^4 candidates, /)).toBeVisible();
    await expect(shortlist(page).getByText('Prepared for Falcon Pay', { exact: true })).toBeVisible();
    await expect(shortlist(page).getByRole('region', { name: 'Summary' }).getByRole('listitem')).toHaveCount(4);
    for (const name of ASSESSED) await expect(shortlist(page).getByRole('region', { name })).toBeVisible();
    await expect(shortlist(page).locator('mark:visible')).toHaveCount(marks);
    await expect(shortlist(page).getByText(/^Source: /)).toHaveCount(sources);
    await expect(shortlist(page).getByText('Observed', { exact: true }).last()).toBeVisible();
    // No email, phone or other contact detail.
    const text = await page.locator('body').innerText();
    expect(text).not.toContain(SARA_EMAIL);
    expect(text.replace(/\D/g, '')).not.toContain(SARA_PHONE.slice(1));
    expect(text).not.toMatch(/[^\s@]+@[^\s@]+\.[^\s@]+/);
    expect(text).not.toMatch(/\+\d[\d\s().-]{7,}\d/);
    // Nothing generated, downloaded, queued or sent.
    expect(sent).toEqual([]);
    expect(downloads).toBe(0);
    expect(await sentAndStored()).toEqual(before);
  });
}

// AIV-P1-175: the top of the shortlist on this spec's agency job: three competencies (Python service engineering needs
// 4, Cost and reliability 3, Retrieval and evaluation 3), each member proven at 5 on the first and claimed at 4 on the
// last, so 1 of 3 is met and the claim never counts.
test('AIV-P1-175 Scenarios: header, tiles and the side-by-side table; Tab to a bar shows its detail', async ({
  page,
}) => {
  await openPreview(page);
  const view = shortlist(page);
  const header = view.locator('header');
  await expect(header.getByText('Prepared for Falcon Pay', { exact: true })).toBeVisible();
  await expect(
    header.getByText('Not shared yet. The link and how long it works are set when you share.', { exact: true }),
  ).toBeVisible();
  await expect(view.getByRole('heading', { level: 2 })).toHaveText('Who should you interview?');
  await expect(
    view.getByText(/^4 candidates, scored out of 100 against the 3 competencies you approved\./),
  ).toBeVisible();
  const glance = view.getByRole('region', { name: 'At a glance' });
  await expect(glance.getByText('Observed', { exact: true })).toHaveCount(4);
  await expect(glance.getByText(/^55$/)).toBeVisible();
  await expect(glance.getByText('1 of 3', { exact: true })).toBeVisible();
  await expect(glance.getByRole('listitem').filter({ hasText: /^In this pack 4$/ })).toHaveCount(1);
  const table = view.getByRole('table', { name: 'Side by side, competency by competency' });
  await expect(table.getByRole('columnheader')).toHaveText(['Competency', ...ASSESSED.map(() => /\S/)]);
  await expect(table.getByRole('rowheader')).toHaveText([
    'Python service engineering55% of the score · needs 4',
    'Cost and reliability25% of the score · needs 3',
    'Retrieval and evaluation20% of the score · needs 3',
  ]);
  const claimed = 'Proven 0 of 5. Up to 4 if claims hold. The job needs 3: 3 short.';
  const claimedBar = table.getByRole('img', { name: claimed }).first();
  await expect(claimedBar).toHaveText('0 / 4');
  // Keyboard: Tab from the top reaches the first bar, scrolling it into view, and its sentence opens and stays.
  const first = table.getByRole('img').first();
  await expect(async () => {
    await page.keyboard.press('Tab');
    await expect(first).toBeFocused({ timeout: 250 });
  }).toPass();
  await expect(page.getByRole('tooltip')).toHaveText(
    'Proven 5 of 5. Up to 5 if claims hold. The job needs 4: above the level needed.',
  );
  // The 4 Python and 4 Cost cells, then the first Retrieval one: the claimed bar.
  for (let i = 0; i < 8; i++) await page.keyboard.press('Tab');
  await expect(claimedBar).toBeFocused();
  await expect(page.getByRole('tooltip')).toHaveText(claimed);
  expect(await css(claimedBar, 'outline-style')).toBe('solid');
  await expect(view.getByText(/ is proven at the level needed on 1 of 3: Python service engineering\.$/)).toBeVisible();
});

// AIV-P1-176: the candidate cards on this spec's pack: all four at 55, so one leads and the others are level; what the
// recruiter knows about Sara, typed on the pack page; no questions asked for yet.
const SARA_KNOWN = [
  'Notice period 30 days',
  'Salary expectation AED 35,000 to 45,000 a month',
  'Location Dubai',
  'Languages English, Arabic',
  'Free for interview Weekdays after 4 pm',
];
async function knowSara(page: Page) {
  await signIn(page, { email: creator });
  await page.goto(packPath);
  const dialog = page.getByRole('dialog', { name: 'What you know about Sara Al Qahtani' });
  await expect(async () => {
    await page.getByRole('button', { name: /^(Add|Edit) what you know about Sara Al Qahtani$/ }).click();
    await expect(dialog).toBeVisible({ timeout: 500 });
  }).toPass();
  await dialog.getByRole('textbox', { name: 'Notice period, in days' }).fill('30');
  await dialog.getByRole('textbox', { name: 'From' }).fill('35000');
  await dialog.getByRole('textbox', { name: 'To' }).fill('45000');
  await dialog.getByRole('textbox', { name: 'Location' }).fill('Dubai');
  await dialog.getByRole('textbox', { name: 'Languages' }).fill('English, Arabic');
  await dialog.getByRole('textbox', { name: 'Free for interview' }).fill('Weekdays after 4 pm');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog).toHaveCount(0);
}
const candidates = (page: Page) => shortlist(page).getByRole('region', { name: 'The candidates' });

test('AIV-P1-176 Scenarios: cards in order with cited evidence, the recruiter box, and the choice recording nothing', async ({
  page,
}) => {
  await knowSara(page);
  await openPreview(page);
  const list = candidates(page);
  await expect(
    list.getByText('In order of proven score. A claim counts zero until someone can inspect it.'),
  ).toBeVisible();
  const cards = list.getByRole('region');
  await expect(cards).toHaveCount(4);
  await expect(cards.first()).toContainText(/^1.+Highest proven score in this pack/);
  for (const i of [1, 2, 3]) await expect(cards.nth(i)).toContainText(new RegExp(`^${i + 1}.+Level with `));
  const sara = list.getByRole('region', { name: 'Sara Al Qahtani' });
  await expect(
    sara.getByRole('img', { name: /^55 of 100 backed by evidence · up to \d+ if claims hold$/ }),
  ).toBeVisible();
  // Proven: the repository's excerpt highlighted; their word: the CV's quote plain under the Claim tag.
  await expect(sara.getByRole('list', { name: 'Proven by their work' })).toContainText(/\[1\]$/);
  await expect(sara.locator('mark').filter({ hasText: 'authored 301 of 340 commits' })).toBeVisible();
  const word = sara.getByRole('list', { name: 'Still their word: test in the interview' }).locator('..');
  await expect(word.locator('mark')).toHaveCount(0);
  await expect(word.getByText('Claim, not yet shown in work').first()).toBeVisible();
  await expect(sara.getByText('Questions worth asking')).toBeVisible();
  await expect(sara.getByText(/^(No questions suggested yet\.|Nothing here needs testing live\.)$/)).toBeVisible();
  // What the recruiter knows, as typed, and nothing for the others.
  const known = sara.getByText('From the recruiter · not checked by Credalent').locator('..');
  await expect(known.locator('dl > div')).toHaveText(SARA_KNOWN);
  await expect(list.getByRole('region', { name: 'Arjun Menon' })).toContainText('Nothing added by the recruiter yet.');
  // The facts reach no score, tile or table: the tiles and table read as before any facts.
  await expect(shortlist(page).getByRole('region', { name: 'At a glance' })).not.toContainText(/AED|Dubai|Weekdays/);
  await expect(shortlist(page).getByRole('table')).not.toContainText(/AED|Dubai|Weekdays/);
  // The choice: shown, disabled on every card, out of the keyboard's reach, and pressing it sends nothing.
  await expect(list.getByText('The hiring owner chooses here. Nothing is recorded in this preview.')).toHaveCount(4);
  for (const label of ['Interview', 'Hold', 'Pass'])
    await expect(list.getByRole('button', { name: label })).toHaveCount(4);
  await expect(list.getByRole('button', { disabled: false })).toHaveCount(0);
  await expect(list.getByRole('textbox', { name: 'Note for the recruiter (optional)', disabled: true })).toHaveCount(4);
  const sent: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') sent.push(request.method());
  });
  const before = await sentAndStored();
  const interview = sara.getByRole('button', { name: 'Interview' });
  await interview.focus();
  await expect(interview).not.toBeFocused();
  await page.keyboard.press('Enter');
  await interview.click({ force: true });
  await expect(page).toHaveURL((url) => url.pathname === `${packPath}/preview`);
  expect(sent).toEqual([]);
  expect(await sentAndStored()).toEqual(before);
});

test.describe('AIV-P1-176 Scenario: A phone layout for the hiring owner', () => {
  test.use({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true });
  test('375 px: no sideways scroll, the table as one block per competency, columns stacked, 44 px controls', async ({
    page,
  }) => {
    await openPreview(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const table = shortlist(page).getByRole('table');
    // No column headers: each competency's block names every member beside their "proven / if claims hold".
    await expect(table.locator('thead')).toBeHidden();
    const first = table.locator('tbody tr').first();
    expect(await css(first, 'display')).toBe('block');
    await expect(first.locator('td')).toHaveCount(4);
    await expect(first.locator('td').first()).toHaveText(/^\S.+\d \/ \d$/);
    // The explicit roles keep it a table for assistive technology as blocks; axe passes at this width.
    await expect(table.getByRole('rowheader')).toHaveCount(3);
    await expectAccessible(page);
    const sara = candidates(page).getByRole('region', { name: 'Sara Al Qahtani' });
    const tops = await Promise.all(
      ['Proven by their work', 'Still their word: test in the interview', 'Questions worth asking'].map(
        async (title) => (await sara.getByText(title, { exact: true }).boundingBox())?.y ?? 0,
      ),
    );
    expect(tops).toEqual([...tops].toSorted((a, b) => a - b));
    expect(new Set(tops).size).toBe(3);
    // The preview's own controls; the job header above it is not this page's (its inline links are text links).
    const short = [];
    const controls = [
      page.getByRole('link', { name: 'Back to the pack' }),
      ...(await shortlist(page).locator(':is(a, button, textarea):visible').all()),
    ];
    expect(controls.length).toBeGreaterThan(12);
    for (const control of controls) {
      const height = (await control.boundingBox())?.height ?? 0;
      if (height < 44) short.push([await control.evaluate((el) => el.outerHTML.slice(0, 160)), height]);
    }
    expect(short).toEqual([]);
  });
});

for (const theme of themes) {
  test(`AIV-P1-176 Scenario: Print matches the screen: band, tiles, table and every card, unsplit, no controls (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPreview(page);
    const names = await candidates(page).getByRole('heading', { level: 4 }).allTextContents();
    await page.emulateMedia({ media: 'print' });
    const band = shortlist(page).locator(':scope > div').first();
    expect(await css(band, 'background-color')).not.toBe('rgba(0, 0, 0, 0)');
    await expect(band.locator('header')).toContainText('Confidential');
    await expect(
      shortlist(page).getByRole('region', { name: 'At a glance' }).getByText('Observed', { exact: true }),
    ).toHaveCount(4);
    const table = shortlist(page).getByRole('table');
    await expect(table.locator('thead')).toBeVisible();
    await expect(table.getByRole('img').first()).toHaveText(/^\d \/ \d$/);
    await expect(table.locator('.score-hatch:visible').first()).toBeAttached();
    // Every card, in screen order, none split across pages.
    await expect(candidates(page).getByRole('heading', { level: 4 })).toHaveText(names);
    for (const card of await candidates(page).getByRole('region').all())
      expect(await css(card, 'break-inside')).toBe('avoid');
    // Left out: the line above the frame, "Back to the pack" and the disabled choices.
    await expect(page.getByText('This is how the hiring owner will see this pack.', { exact: false })).toBeHidden();
    await expect(page.getByRole('link', { name: 'Back to the pack' })).toBeHidden();
    await expect(page.getByText('The hiring owner chooses here. Nothing is recorded in this preview.')).toHaveCount(4);
    for (const hint of await page
      .getByText('The hiring owner chooses here. Nothing is recorded in this preview.')
      .all())
      await expect(hint).toBeHidden();
    await expect(candidates(page).getByRole('button')).toHaveCount(0);
  });
}

for (const theme of themes) {
  test(`AIV-P1-175 Scenario: Accent contrast and dark mode: axe passes with the tiles and table, no page scroll at 200 % (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPreview(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    // Hover shows a bar's sentence as focus and tap do; Escape closes it, and axe runs on the page itself.
    const firstBar = shortlist(page).getByRole('table').getByRole('img').first();
    await firstBar.hover();
    await expect(page.getByRole('tooltip')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await expectAccessible(page);
    // 200 % zoom: half the CSS width; the table scrolls in its own frame, the page does not.
    await page.setViewportSize({ width: 640, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}

for (const theme of themes) {
  test(`AIV-P1-116 Scenario: Keyboard and contrast: Tab reaches "Back to the pack" with a visible focus, axe passes (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openPreview(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    const back = page.getByRole('link', { name: 'Back to the pack' });
    await expect(async () => {
      await page.keyboard.press('Tab');
      await expect(back).toBeFocused({ timeout: 250 });
    }).toPass();
    expect(await css(back, 'outline-style')).toBe('solid');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL((url) => url.pathname === packPath);
    await expect(page.getByRole('link', { name: 'Preview the client view' })).toBeVisible();
  });
}

// SAFETY: mutation check: the job layout returned its children instead of forbidden() for a job not granted -> this test failed (no 403 page)
test("AIV-P1-116 Scenario: Only the recruiter's jobs: a hiring owner granted another job is refused the preview", async ({
  page,
}) => {
  await signIn(page, { email: otherOwner });
  await page.goto(`${packPath}/preview`);
  await expect(page.getByText('You do not have access to this. Ask your workspace admin.')).toBeVisible();
  await expect(page.getByText('Round 2 shortlist')).toHaveCount(0);
  await expect(page.getByText('Sara Al Qahtani')).toHaveCount(0);
});

for (const theme of themes) {
  test(`axe passes with the pack preview open, and Cancel changes nothing (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    await openRanking(page);
    await tick(page, 'Maria Santos');
    await bar(page).getByRole('button', { name: 'Add to decision pack' }).click();
    await expect(preview(page)).toContainText('Not yet scored, so not added');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    await expectAccessible(page);
    await preview(page).getByRole('button', { name: 'Cancel' }).click();
    await expect(preview(page)).toHaveCount(0);
    await expect(row(page, 'Maria Santos')).not.toContainText('In shortlist pack');
    // Cancel keeps the selection (AIV-P1-149).
    await expect(row(page, 'Maria Santos').getByRole('checkbox')).toBeChecked();
    await expect(bar(page).getByRole('status')).toHaveText('1 selected');
  });
}

/** Sets the job's title in the database: a change the ranking shows only once a server refresh has arrived. */
async function retitle(title: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    await withWorkspace(db, workspaceId, async (tx) => {
      // The job table's second policy: a member's job scope, here every job as for an admin.
      await tx.execute(sql`select set_config('app.job_scope', 'all', true)`);
      await tx.execute(sql`update jobs.job set title = ${title} where id = ${jobId}`);
    });
  } finally {
    await db.$client.end();
  }
}

for (const theme of themes) {
  // SAFETY: mutation check: useRankingController read the selection from useSearchParams() on every render, as before
  // AIV-P1-149 -> this test failed (Sara's box stayed unticked while the refresh was held: Next's useSearchParams does
  // not follow the URL until the refresh lands, so a second tick started from the stale selection and lost the first)
  test(`AIV-P1-149 Scenario: A server refresh in flight does not wipe a tick (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
    const table = await openRanking(page);
    // Hydrated: a tick and its undo both took. From here one key press is one tick, with no retry to hide a lost one.
    // click(), not uncheck(): the mutation check must reach the held refresh, and uncheck() fails the old code here.
    await tick(page, 'Maria Santos');
    await table.getByRole('checkbox', { name: 'Select Maria Santos' }).click();
    await expect(bar(page)).toHaveCount(0);

    const held = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    // The refresh's response (React Server Components payload), fetched from the server and then held back.
    await page.route(
      (url) => url.pathname === `/app/jobs/${jobId}/candidates`,
      async (route) => {
        const headers = route.request().headers();
        if (headers['rsc'] !== '1' || headers['next-router-prefetch']) return route.fallback();
        const response = await route.fetch();
        held.resolve();
        await released.promise;
        await route.fulfill({ response });
      },
    );
    await retitle('Senior AI Engineer, refreshed');
    try {
      // The router Next exposes on the page: the same refresh a confirmed bulk action or a merge starts.
      await page.evaluate(() => (window as unknown as { next: { router: { refresh(): void } } }).next.router.refresh());
      await held.promise;
      await table.getByRole('checkbox', { name: 'Select all 5 shown' }).focus();
      const sara = table.getByRole('checkbox', { name: 'Select Sara Al Qahtani' });
      await expect(async () => {
        await page.keyboard.press('Tab');
        await expect(sara).toBeFocused({ timeout: 250 });
      }).toPass();
      await page.keyboard.press('Space');
      await expect(sara).toBeChecked();
      released.resolve();
      // The refresh has arrived: the page shows the title it was rendered with.
      await expect(page).toHaveTitle('Senior AI Engineer, refreshed: Ranking · Credalent');
      await expect(sara).toBeChecked();
      await expect(table.getByRole('checkbox', { checked: true })).toHaveCount(1);
      await expect(bar(page).getByRole('status')).toHaveText('1 selected');
      await expect(bar(page).getByRole('button', { name: 'Add to decision pack' })).toBeVisible();
      // One opaque application id and nothing else: no name, email or score (AGENTS.md 1.2).
      await expect(page).toHaveURL((url) => /^\?selected=[0-9a-f-]{36}$/.test(url.search));
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expectAccessible(page);
    } finally {
      released.resolve();
      await retitle('Senior AI Engineer');
    }
  });
}

test('AIV-P1-149 Scenario: The selection still survives a reload and the filters; an id not on this ranking is ignored', async ({
  page,
}) => {
  const table = await openRanking(page);
  await tick(page, 'Sara Al Qahtani');
  await tick(page, 'Arjun Menon');
  await expect(page).toHaveURL((url) => /^\?selected=[0-9a-f-]{36}(%2C|,)[0-9a-f-]{36}$/.test(url.search));
  twoSelected = new URL(page.url()).searchParams.get('selected') ?? '';
  await page.reload();
  for (const name of ['Sara Al Qahtani', 'Arjun Menon'])
    await expect(table.getByRole('checkbox', { name: `Select ${name}` })).toBeChecked();
  await expect(bar(page).getByRole('status')).toHaveText('2 selected');
  // The ticked boxes come with the server's HTML, so they do not show the page has hydrated: typing before it is lost.
  await expect(async () => {
    await page.getByRole('searchbox', { name: 'Search candidates' }).fill('menon');
    await expect(table.getByRole('checkbox', { name: /^Select [A-Z]/ })).toHaveCount(1, { timeout: 1000 });
  }).toPass();
  await expect(bar(page).getByRole('status')).toHaveText('2 selected · 1 not shown in the table');

  // An id that is no row of this ranking is ignored.
  await page.goto(`/app/jobs/${jobId}/candidates?selected=${twoSelected},${crypto.randomUUID()}`);
  await expect(bar(page).getByRole('status')).toHaveText('2 selected');
});

// The server gives an interviewer no bulk action (AGENTS.md 1.3), so the page offers no selection to restore.
test('AIV-P1-149 Scenario: A member with no bulk action gets no selection, whatever the URL says', async ({ page }) => {
  // Two valid ids, from the test before this one.
  expect(twoSelected).toMatch(/^[0-9a-f-]{36},[0-9a-f-]{36}$/);
  await signIn(page, { email: interviewer });
  await page.goto(`/app/jobs/${jobId}/candidates?selected=${twoSelected}`);
  const table = page.getByRole('table', { name: 'Ranked candidates' });
  await expect(table.getByRole('row').filter({ hasText: 'Sara Al Qahtani' })).toBeVisible();
  await expect(table.getByRole('checkbox')).toHaveCount(0);
  await expect(bar(page)).toHaveCount(0);
});
