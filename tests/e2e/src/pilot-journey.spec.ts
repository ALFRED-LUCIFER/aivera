import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { expectAccessibleInBothThemes, t } from './a11y.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { pickJobTypeAndTitle } from './gallery.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-165 Definition of done: one pilot recruiter runs the whole path, axe clean in light and dark at every screen:
// sign in, add a job, approve its rubric, add CVs, their statuses, the ranking, Compare, a profile, invite to interview,
// the Round 1 scorecard, a decision pack, record a decision, and the print view. Nothing is sent: the notifications
// outbox and messages stay empty for the whole journey. Ayesha is the admin of a fresh approved workspace (made through
// the contracts as workspaces.ts makes one; ops-approvals.spec.ts proves those screens) with no hiring owner, so she
// approves the rubric and records the decision herself, as the pilot runs it. The rubric comes from the fake model
// (ai-fixtures.json, senior-ai-engineer). Reads and assessments are written as the worker leaves them (cv-status.spec.ts).
// shortcut: CVs arrive through intake's contract because the harness has no Blob storage (add-applicants.spec.ts);
// drive the Add CVs dialog when e2e gets Azurite.

const DESCRIPTION =
  'You will ship and run LLM assistants and retrieval systems that real merchants use every day. You will build ' +
  'the eval sets and retrieval metrics that decide what we ship. You will write production Python services, with ' +
  'tests, and deploy them yourself. You keep latency, cost per request and incidents in check. ' +
  'The assistant answers merchants in Arabic and English.';
const ASSESSED = ['Daniel Novak', 'Priya Nair', 'Maria Santos'] as const;

/** Anything that could reach someone from this workspace: queued notifications and their relay events. */
async function sent(workspaceId: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => ({
      messages: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.message`))[0]?.n,
      outbox: (await tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.outbox`))[0]?.n,
    }));
  } finally {
    await db.$client.end();
  }
}

/** Five CVs on the job: three read and assessed from cited evidence, one still being read, one whose read failed. */
async function addCvs(workspaceId: string, userId: string, jobId: string) {
  const stamp = Date.now();
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const audit = createAudit(db);
    const workspaces = createWorkspaces(db, audit);
    const jobs = createJobs(workspaces, audit);
    const applied = createCandidateJobResolver(jobs);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const evidence = createEvidence(workspaces, audit, undefined, applied);
    const assessment = createAssessment(workspaces, audit, jobs, undefined, applied);
    await workspaces.withWorkspace({ userId }, workspaceId, async (ctx) => {
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, jobId);
      if (!rubric) throw new Error('The rubric was not approved.');
      const [strong, claimed] = rubric.competencies;
      for (const [i, name] of [...ASSESSED, 'Unnamed applicant', 'Unnamed applicant'].entries()) {
        const { personId } = await receiveConfirmed(intake, ctx, {
          jobId,
          person: {
            displayName: name,
            identifiers: [{ type: 'cv_hash', value: `${stamp}${i}`.padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        });
        if (i >= ASSESSED.length) {
          // As the worker leaves a CV it is reading, and one it could not read.
          const fileId = crypto.randomUUID();
          await ctx.tx.execute(sql`insert into files.file (id, workspace_id, purpose, content_type, file_name,
            size_bytes, status, blob_path, uploaded_by, created_at) values (${fileId}, ${workspaceId}, 'cv',
            'application/pdf', ${`cv-${i}.pdf`}, 2048, 'clean', ${`cvs/w/${workspaceId}/${fileId}`}, ${userId}, now())`);
          const { sourceId } = await evidence.requestCvParse(ctx, { candidateId: personId, fileId, synthetic: true });
          await ctx.tx.execute(
            sql`update evidence.cv_parse set status = ${i === 3 ? 'pending' : 'failed'} where source_id = ${sourceId}`,
          );
          continue;
        }
        for (const [competency, level, kind] of [
          [strong, 5 - i, 'repository'],
          [claimed, 4, 'cv'],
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
                competencies: [{ jobId, competencyId: competency?.id ?? '', level }],
              },
            ],
            synthetic: true,
          });
        await assessment.assessCandidate(ctx, {
          candidateId: personId,
          jobId,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, personId, jobId),
        });
      }
    });
  } finally {
    await db.$client.end();
  }
}

const table = (page: Page) => page.getByRole('table', { name: t('ranking.caption') });
const row = (page: Page, name: string) => table(page).getByRole('row').filter({ hasText: name });
const preview = (page: Page) => page.getByRole('region', { name: /^Preview: / });
/**
 * Presses Enter on `target` until `then` holds: a key press before the page hydrates is lost. A slow action may land
 * after the attempt gave up, taking `target` away (a save that navigates), so a retry presses only while it is there.
 */
async function press(target: ReturnType<Page['getByRole']>, then: () => Promise<void>) {
  await expect(async () => {
    if (await target.isVisible()) {
      await target.focus();
      await target.page().keyboard.press('Enter');
    }
    await then();
  }).toPass();
}

test('The whole pilot path, in light and dark with axe clean, and nothing is sent', async ({ page }) => {
  // 23 states, axe-scanned in light and dark; 90 s ran out at the ranking's "Add 2 to the pack" confirm and at the axe
  // scan after the decisions are recorded (run 46193618103). AIV-P1-171: 2 x the slowest of 5 green runs (1.4 min, at
  // most 87 s, run 46745051568; also 46739708909, 46750579534, 46752334026), rounded up to 10 s = 180 s.
  test.setTimeout(180_000);
  const stamp = Date.now();
  const admin = `ayesha+journey-${stamp}@example.com`;
  const { workspaceId, creatorUserId } = await approvedWorkspace(admin, `Journey ${stamp}`);
  const title = `Pilot AI Engineer ${stamp}`;
  expect(await sent(workspaceId)).toEqual({ messages: 0, outbox: 0 });

  // Sign in, to My desk.
  await page.goto('/sign-in');
  await expectAccessibleInBothThemes(page);
  await signIn(page, { email: admin });
  await expect(page).toHaveURL(/\/app$/);
  // AIV-P1-266: a new workspace's desk greets her, needs nothing from her yet and leads with Add a job.
  await expect(page.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening)$/ })).toBeVisible();
  await expect(page.getByText(/^\w+day \d{1,2} \w+\. Nothing needs you today\.$/)).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Add a job: the fake model drafts its competencies, then Job saved.
  await page.goto('/app/jobs/new');
  await pickJobTypeAndTitle(page, title);
  await page.getByLabel(t('jobNew.description')).fill(DESCRIPTION);
  await expectAccessibleInBothThemes(page);
  await page.getByRole('button', { name: t('jobNew.submit') }).click();
  await expect(page.getByRole('table', { name: t('jobDraft.suggestionsCaption') })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await press(page.getByRole('button', { name: t('jobNew.save') }), () =>
    expect(page.getByRole('heading', { level: 1, name: t('jobNew.savedTitle') })).toBeVisible({ timeout: 2000 }),
  );
  await expectAccessibleInBothThemes(page);

  // Job and rubric: approve version 1 herself, after the preview, with a reason.
  await page.getByRole('link', { name: t('jobNew.reviewRubric') }).click();
  await page.waitForURL(/\/rubric$/);
  const jobId = /\/app\/jobs\/([0-9a-f-]{36})\/rubric$/.exec(new URL(page.url()).pathname)?.[1] ?? '';
  expect(jobId).not.toBe('');
  await expectAccessibleInBothThemes(page);
  const card = page.getByRole('dialog', { name: t('rubric.decide.previewTitle', { version: 1 }) });
  await press(page.getByRole('button', { name: t('rubric.decide.approve') }), () =>
    expect(card).toBeVisible({ timeout: 1000 }),
  );
  await card.getByRole('textbox', { name: t('rubric.decide.reason') }).fill('Matches the job description');
  await expectAccessibleInBothThemes(page);
  await card.getByRole('button', { name: t('rubric.decide.confirmApprove') }).click();
  await expect(page.getByRole('status').filter({ hasText: t('rubric.decide.approved', { version: 1 }) })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Jobs lists it, approved.
  await page.goto('/app/jobs');
  await expect(page.getByRole('link', { name: title })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Add CVs: the dialog from the job header, then the CVs arrive.
  await page.goto(`/app/jobs/${jobId}/candidates`);
  const dialog = page.getByRole('dialog', { name: t('addApplicants.title') });
  await press(page.getByRole('button', { name: t('addApplicants.open') }), () =>
    expect(dialog).toBeVisible({ timeout: 1000 }),
  );
  await expectAccessibleInBothThemes(page);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await addCvs(workspaceId, creatorUserId, jobId);

  // Statuses and the ranking: every CV listed, each with its own status; nobody is rejected.
  await page.reload();
  await expect(table(page).getByRole('checkbox', { name: /^Select / })).toHaveCount(6);
  await expect(row(page, t('evidence.cvStatus.pending'))).toHaveCount(1);
  await expect(row(page, t('evidence.cvStatus.failed'))).toHaveCount(1);
  for (const name of ASSESSED) await expect(row(page, name)).toBeVisible();
  await expect(row(page, ASSESSED[0])).toContainText(/\d+/);
  await expectAccessibleInBothThemes(page);

  // Compare Daniel and Priya.
  for (const name of ASSESSED.slice(0, 2))
    await expect(() =>
      table(page)
        .getByRole('checkbox', { name: t('ranking.bulk.selectRow', { name }) })
        .check({ timeout: 1000 }),
    ).toPass();
  await page
    .getByRole('region', { name: t('ranking.bulk.label') })
    .getByRole('button', { name: t('ranking.bulk.compare.ready') })
    .click();
  await expect(page.getByRole('heading', { level: 1, name: t('compare.title') })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Daniel at a glance (AIV-P1-264): his match, the suggestion and the proof behind it, from the ranking.
  await page.goto(`/app/jobs/${jobId}/candidates`);
  await row(page, ASSESSED[0]).getByRole('link', { name: ASSESSED[0] }).click();
  await expect(page.getByRole('heading', { level: 1, name: ASSESSED[0], exact: true })).toBeVisible();
  const glance = page.getByRole('region', { name: t('evidenceProfile.simple.summary') });
  await expect(glance.getByRole('img', { name: /backed by evidence/ })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: t('evidenceProfile.simple.skills') })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: t('evidenceProfile.simple.detail') })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Invite him to interview, after the preview.
  await press(glance.getByRole('button', { name: t('evidenceProfile.simple.invite') }), () =>
    expect(preview(page)).toBeVisible({ timeout: 1000 }),
  );
  await expect(preview(page)).toContainText(t('rubric.decide.previewFooter'));
  await expectAccessibleInBothThemes(page);
  await preview(page)
    .getByRole('button', { name: t('ranking.choose.confirm', { count: 1 }) })
    .click();
  await expect(page.getByText(t('ranking.choose.done', { count: 1 }))).toBeVisible();

  // Interviews lists him; his Round 1 scorecard, rated and submitted.
  await page.goto('/app/interviews');
  const interviews = page.getByRole('table', { name: t('interviews.caption') });
  await expect(interviews.getByRole('row').filter({ hasText: ASSESSED[0] })).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await press(interviews.getByRole('button', { name: t('interviews.startFor', { name: ASSESSED[0] }) }), () =>
    expect(
      page.getByRole('heading', {
        level: 1,
        name: t('scorecard.title', { name: ASSESSED[0], round: t('interviews.roundNumber', { n: 1 }) }),
      }),
    ).toBeVisible({ timeout: 2000 }),
  );
  await expectAccessibleInBothThemes(page);
  const clearly = page.getByRole('radio', { name: t('scorecard.ratings.clearly_shown') }).first();
  await expect(async () => {
    await clearly.focus();
    await page.keyboard.press('Space');
    await expect(clearly).toBeChecked({ timeout: 500 });
  }).toPass();
  await page.getByLabel(t('scorecard.note')).first().fill('Walked through the eval set he built');
  const submit = page.getByRole('button', { name: t('scorecard.submit') });
  // The autosave disables Submit while it saves.
  await expect(submit).toBeEnabled();
  // One competency rated of the job's scoring guide: the rest stay gaps once the person confirms it (AIV-P1-172).
  const competencies = await page.getByRole('radiogroup', { name: /^Your assessment/ }).count();
  expect(competencies).toBeGreaterThan(1);
  await submit.click();
  await expect(page.getByRole('alert').filter({ hasText: t('scorecard.unrated.submitAnyway') })).toContainText(
    t('scorecard.unrated.ask', { count: competencies - 1, of: competencies }),
  );
  await page.getByRole('button', { name: t('scorecard.unrated.submitAnyway') }).click();
  const submitted = page.getByRole('status').filter({ hasText: t('scorecard.outcome.updated', { name: ASSESSED[0] }) });
  await expect(submitted).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // A decision pack of Daniel and Priya, from the ranking, after the preview.
  await page.goto(`/app/jobs/${jobId}/candidates`);
  for (const name of ASSESSED.slice(0, 2))
    await expect(() =>
      table(page)
        .getByRole('checkbox', { name: t('ranking.bulk.selectRow', { name }) })
        .check({ timeout: 1000 }),
    ).toPass();
  await page
    .getByRole('region', { name: t('ranking.bulk.label') })
    .getByRole('button', { name: t('ranking.bulk.pack') })
    .click();
  await preview(page)
    .getByRole('textbox', { name: t('ranking.pack.name') })
    .fill('Round 2 shortlist');
  await expectAccessibleInBothThemes(page);
  await preview(page)
    .getByRole('button', { name: t('ranking.pack.confirm', { count: 2 }) })
    .click();
  await page.getByRole('link', { name: t('ranking.pack.open') }).click();
  const packTitle = t('decisionPack.title', { name: 'Round 2 shortlist', job: title });
  await expect(page.getByRole('heading', { level: 2, name: packTitle })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Record the decision: she decides each member directly, after a preview (AIV-P1-217).
  // Every member gets a decision: Daniel advances, Priya is held. The radios sit visually hidden under their labels.
  for (const [name, option] of [
    [ASSESSED[0], 'advance'],
    [ASSESSED[1], 'hold'],
  ] as const) {
    const radio = page
      .getByRole('radiogroup', { name: t('decisionPack.record.legend', { name }) })
      .getByRole('radio', { name: t(`decisionPack.record.options.${option}`) });
    await expect(radio).toBeEnabled();
    await expect(async () => {
      await radio.focus();
      await page.keyboard.press('Space');
      await expect(radio).toBeChecked({ timeout: 250 });
    }).toPass();
  }
  await page.getByRole('button', { name: t('decisionPack.record.submit'), exact: true }).click();
  const recording = page.getByRole('region', { name: t('decisionPack.record.preview.title', { count: 2 }) });
  // AIV-P1-272: a starting reason, copied on request into each candidate's own reason.
  await recording
    .getByRole('textbox', { name: t('decisionPack.record.preview.starting') })
    .fill('Strongest inspected evaluation work');
  await recording.getByRole('button', { name: t('decisionPack.record.preview.copy') }).click();
  await expectAccessibleInBothThemes(page);
  await recording.getByRole('button', { name: t('decisionPack.record.preview.confirm', { count: 2 }) }).click();
  await expect(page.getByRole('status').filter({ hasText: /^Decisions recorded by you/ })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // The print hand-off: the preview as the hiring owner sees it, printed with no controls.
  await page.getByRole('link', { name: t('decisionPack.openPreview') }).click();
  const shortlist = page.getByRole('article', { name: packTitle });
  await expect(shortlist).toBeVisible();
  await expectAccessibleInBothThemes(page);
  await page.emulateMedia({ media: 'print' });
  const app = page.locator('body > :not(nextjs-portal)');
  await expect(app.getByRole('navigation')).toHaveCount(0);
  await expect(app.getByRole('button')).toHaveCount(0);
  await expect(app.getByRole('link')).toHaveCount(0);
  await expect(shortlist.getByRole('region', { name: ASSESSED[0] })).toBeVisible();

  // Nothing was queued or sent to anyone across the whole journey (AIV-P1-165 §16), with sending on in this app.
  // SAFETY: mutation check: queueDecisionEmail emailing the approver of a draft never sent -> this test failed (1 and 1)
  expect(await sent(workspaceId)).toEqual({ messages: 0, outbox: 0 });
});
