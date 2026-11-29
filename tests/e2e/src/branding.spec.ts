import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { withWorkspace } from '@credalent/db';
import { createDb } from '@credalent/db/client';
import { createDecisions } from '@credalent/decisions/composition';
import { createEvidence } from '@credalent/evidence/composition';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import type { Accent } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { BrowserContext, Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { receiveConfirmed } from '../confirmedBatch.ts';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { expectAccessible, themes } from './gallery.ts';
import { approvedWorkspace, syntheticUser } from './workspaces.ts';

// AIV-P2-077, a J1 step: the admin of "Gulf Talent Partners" sets the workspace's accent in Settings > Branding, by
// keyboard; a refused logo saves nothing; a recruiter reads the section only; the decision pack and its hiring-owner
// preview carry the branding, the "GT" tile on the default accent before anything is saved. Its own workspace, so no
// other spec's pages change. Serial: the fallback test runs before anything is saved.
// shortcut: this harness has no Blob storage (AZURE_STORAGE_BLOB_URL unset), so no logo is stored here: the upload, its
// clean bytes and the save with a logo are proven against Azurite and PostgreSQL in tests/integration/src/branding.test.ts,
// and the logo's image on the pack in PackPreview.test.tsx; add the upload here when Azurite joins the e2e harness.
test.describe.configure({ mode: 'serial' });

let admin: string;
let recruiter: string;
let workspaceId: string;
let creatorUserId: string;
let name: string;
let packPath: string;

test.beforeAll(async () => {
  const stamp = Date.now();
  admin = `alex+brand-${stamp}@example.com`;
  recruiter = `zaid+brand-${stamp}@example.com`;
  name = `Gulf Talent Partners ${stamp}`;
  ({ workspaceId, creatorUserId } = await approvedWorkspace(admin, name));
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
    await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status)
          values (${workspaceId}, ${recruiterId}, 'recruiter', 'active')`,
      );
      const job = await jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic e2e job for workspace branding.',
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
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, workspaceId, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      const { personId } = await receiveConfirmed(intake, ctx, {
        jobId: job.id,
        person: {
          displayName: 'Sara Al Qahtani',
          identifiers: [{ type: 'cv_hash', value: `${stamp}`.padStart(64, '0') }],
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
      const { packId } = await decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: job.id,
        name: 'Round 2 shortlist',
        members: [{ candidateId: personId }],
      });
      packPath = `/app/jobs/${job.id}/packs/${packId}`;
    });
  } finally {
    await db.$client.end();
  }
});

/** The branding row and its audit entries, read in this spec's workspace. */
async function stored() {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    return await withWorkspace(db, workspaceId, async (tx) => ({
      branding: [...(await tx.execute<{ accent: string }>(sql`select accent from workspaces.branding`))],
      audited: [
        ...(await tx.execute<{ before: unknown; after: unknown }>(
          sql`select before, after from audit.entry where action = 'workspace.settings_changed'`,
        )),
      ],
    }));
  } finally {
    await db.$client.end();
  }
}

async function saveAccent(accent: Accent) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    await workspaces.withWorkspace({ userId: creatorUserId }, workspaceId, (ctx) =>
      workspaces.saveBranding(ctx, { name, accent, logoFileId: null }),
    );
  } finally {
    await db.$client.end();
  }
}

const tile = (page: Page) => page.getByRole('img', { name: `${name} logo` });
const accentGroup = (page: Page) => page.getByRole('radiogroup', { name: 'Accent colour' });

async function open(page: Page, context: BrowserContext, baseURL: string | undefined, email: string, theme = 'light') {
  await context.addCookies([{ name: 'theme', value: theme, url: baseURL ?? '' }]);
  await signIn(page, { email });
}

/** The pack and its preview each show the tile on `accent`, the accent strip or band and "Powered by Credalent". */
async function expectPackBranding(page: Page, accent: Accent) {
  for (const path of [packPath, `${packPath}/preview`]) {
    await page.goto(path);
    await expect(tile(page)).toHaveText('GT');
    await expect(tile(page)).toHaveClass(new RegExp(`\\bbg-accent-${accent}\\b`));
    await expect(page.getByText(/^Powered by Credalent$/)).toBeVisible();
    // The pack's accent strip, or the preview's header band in the accent (AIV-P1-175).
    await expect(page.locator(`div.bg-accent-${accent}`)).toHaveCount(1);
  }
}

test('Scenario: No branding set: the pack and its preview show the "GT" tile on the default accent', async ({
  page,
  context,
  baseURL,
}) => {
  await open(page, context, baseURL, admin);
  await expectPackBranding(page, 'ink');
  await page.goto(packPath);
  await page.getByRole('link', { name: 'Preview as the hiring owner sees it' }).click();
  await expect(page).toHaveURL(new RegExp(`${packPath}/preview$`));
});

test('Scenario Outline: Logos that are refused: each message, and nothing is saved', async ({
  page,
  context,
  baseURL,
}) => {
  await open(page, context, baseURL, admin);
  await page.goto('/app/settings');
  await page.getByRole('navigation', { name: 'Settings sections' }).getByRole('link', { name: 'Branding' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Branding' })).toBeVisible();
  const input = page.locator('input[type="file"]');
  for (const [file, message] of [
    [png('logo-128.png', 128, 128), 'Use a square logo of at least 256 px.'],
    [png('logo-wide.png', 600, 300), 'Use a square logo of at least 256 px.'],
    [
      { name: 'logo.gif', mimeType: 'image/gif', buffer: Buffer.from('GIF89a\u0000\u0002\u0000\u0002') },
      'Use a PNG or SVG file.',
    ],
  ] as const) {
    // Retried until React has hydrated: before that the input's change reaches no handler.
    await expect(async () => {
      await input.setInputFiles(file);
      await expect(page.getByText(message)).toBeVisible({ timeout: 1000 });
    }).toPass();
    await expect(tile(page).first()).toHaveText('GT');
  }
  expect(await stored()).toEqual({ branding: [], audited: [] });
});

for (const theme of themes)
  test(`Scenario: Accessible choices: each accent a labelled radio, keyboard reachable, axe clean (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await open(page, context, baseURL, admin, theme);
    await page.goto('/app/settings/branding');
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
    for (const label of ['Deep teal', 'Ink', 'Mulberry', 'Amber'])
      await expect(accentGroup(page).getByRole('radio', { name: label, exact: true })).toBeVisible();
    await expect(accentGroup(page).getByRole('radio', { name: 'Ink' })).toBeChecked();
    await expect(page.getByRole('button', { name: 'Save branding' })).toHaveCount(1);
    await expectAccessible(page);
    // Keyboard: the checked accent takes focus, and the arrow keys move the choice.
    await accentGroup(page).getByRole('radio', { name: 'Ink' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(accentGroup(page).getByRole('radio', { name: 'Deep teal' })).toBeChecked();
    await expect(accentGroup(page).getByRole('radio', { name: 'Deep teal' })).toBeFocused();
  });

test('Scenario: Set the accent: "Deep teal" saved by keyboard, in the preview, audited, and on the decision pack', async ({
  page,
  context,
  baseURL,
}) => {
  await open(page, context, baseURL, admin);
  await page.goto('/app/settings/branding');
  const teal = accentGroup(page).getByRole('radio', { name: 'Deep teal' });
  await expect(async () => {
    await accentGroup(page).getByRole('radio', { name: 'Ink' }).focus();
    await page.keyboard.press('ArrowLeft');
    await expect(teal).toBeChecked({ timeout: 1000 });
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Save branding' })).toBeFocused({ timeout: 1000 });
    await page.keyboard.press('Enter');
    await expect(page.getByText('Branding saved.')).toBeVisible({ timeout: 2000 });
  }).toPass();
  // The preview: the tile on the accent, the name and "powered by Credalent".
  await expect(tile(page).first()).toHaveClass(/\bbg-accent-teal\b/);
  await expect(page.getByText('powered by Credalent', { exact: true }).locator('..')).toContainText(name);
  await page.reload();
  await expect(teal).toBeChecked();
  const { branding, audited } = await stored();
  expect(branding).toEqual([{ accent: 'teal' }]);
  expect(audited).toEqual([{ before: { accent: 'ink' }, after: { accent: 'teal' } }]);
  await expectPackBranding(page, 'teal');
});

test('Scenario: Only admins change branding: a recruiter reads it, with no "Save branding"', async ({
  page,
  context,
  baseURL,
}) => {
  await open(page, context, baseURL, recruiter);
  await page.goto('/app/settings/branding');
  await expect(page.getByText('Only an admin can change the branding.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save branding' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^(Replace|Upload logo)$/ })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Workspace name' })).toHaveAttribute('readonly', '');
  await expect(accentGroup(page).getByRole('radio', { name: 'Deep teal' })).toBeDisabled();
  await expectAccessible(page);
});

for (const theme of themes)
  test(`Scenario: The accent never stands in for the highlighter and keeps its contrast: "Amber" on the pack (${theme})`, async ({
    page,
    context,
    baseURL,
  }) => {
    await saveAccent('amber');
    await open(page, context, baseURL, admin, theme);
    await expectPackBranding(page, 'amber');
    await expectAccessible(page);
    await page.goto(packPath);
    await expect(tile(page)).toBeVisible();
    await expectAccessible(page);
  });

/** A PNG of `width` by `height` as the logo rules read it: the signature and its IHDR chunk. */
function png(fileName: string, width: number, height: number) {
  const buffer = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return { name: fileName, mimeType: 'image/png', buffer };
}
