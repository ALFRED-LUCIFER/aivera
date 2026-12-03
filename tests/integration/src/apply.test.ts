import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { BlobServiceClient, StorageSharedKeyCredential } from '@azure/storage-blob';
import { AzuriteContainer, type StartedAzuriteContainer } from '@testcontainers/azurite';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import type { CandidateAccountsContract } from '@credalent/candidate-accounts';
import { candidateAccountsIn, createCandidateAccounts } from '@credalent/candidate-accounts/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { createApplyUploads, createBlobStore } from '@credalent/files/composition';
import { IntakeError, type IntakeContract } from '@credalent/intake';
import { createIntake, readApplicationSourceAsSystem } from '@credalent/intake/composition';
import type { ApplyReads, Competency, JobsContract } from '@credalent/jobs';
import { createApplyReads, createJobs, createPublicJobs } from '@credalent/jobs/composition';
import {
  WorkspacePausedError,
  type CandidateSite,
  type WorkspaceContext,
  type WorkspacesContract,
} from '@credalent/workspaces';
import { createCandidateSite, createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P3-008 "Apply for a job" against real PostgreSQL (as the non-owner aivera_app role) and Azurite: the apply form's
// read of a published job, its CV upload, and the one workspace transaction that writes the application, its outbox
// event, the consent and the workspace link. `apply` below mirrors apps/web/src/features/candidate-apply/services/submitApplication.ts
// (a test package may not import the app, AGENTS.md 9.4); keep the two in step. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of the demo workspace
const SARA = '0190d4a2-0000-7000-8000-00000000c501'; // a candidate account (identity user id)
const KEY = '0190d4a2-0000-7000-8000-00000000a901'; // a form's random upload key
const OTHER_KEY = '0190d4a2-0000-7000-8000-00000000a902';
const PDF = 'application/pdf';
const NOW = new Date('2026-11-25T09:00:00.000Z');

let pg: StartedPostgreSqlContainer;
let azurite: StartedAzuriteContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let reads: ApplyReads;
let site: CandidateSite;
let accounts: CandidateAccountsContract;
let uploads: ReturnType<typeof createApplyUploads>;
let w1: string;
let sae: string;
let qa: string;
let saeSlug: string;
let qaSlug: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${pg.getHost()}:${pg.getPort()}/${pg.getDatabase()}`;
const as = <T>(fn: (ctx: WorkspaceContext) => Promise<T>) => workspaces.withWorkspace({ userId: ALEX }, w1, fn);
const count = async (table: string) =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(table)}`))[0]?.n);

const rubricOf = (rows: [string, number][]): Competency[] =>
  rows.map(([name, weightPercent], i) => ({
    name,
    evidenceExpected: `Evidence for ${name}`,
    weightPercent,
    levelNeeded: 3,
    type: i < 2 ? 'mandatory' : 'desirable',
    origin: 'from_description',
  }));
// The heaviest two are not first in the list, so picking the first two would fail.
const SAE_RUBRIC = rubricOf([
  ['Python service engineering', 15],
  ['LLM systems in production', 25],
  ['Product judgement', 15],
  ['Retrieval and evaluation', 20],
  ['Data privacy by design', 15],
  ['Clear technical writing', 10],
]);
const QA_RUBRIC = rubricOf([
  ['Defect finding and reporting', 20],
  ['Test automation design', 30],
  ['CI integration', 15],
  ['Test data', 15],
  ['Communication', 10],
  ['Domain knowledge', 10],
]);

async function approved(jobId: string, competencies: Competency[]) {
  const version = await as((ctx) => jobs.saveRubric(ctx, jobId, { successStatement: 'Ships.', competencies }));
  await as((ctx) => jobs.submitRubric(ctx, version.id));
  await as((ctx) => jobs.approveRubric(ctx, version.id));
}

/** The browser's part: ask for a ticket as this form's key, PUT the file; settled clean (scanning is off). */
async function uploadCv(applyKey: string, body: Buffer, settle = true) {
  const ticket = await uploads.inUploader(w1, applyKey, (u) =>
    uploads.requestUpload(u, { fileName: 'cv.pdf', contentType: PDF, size: body.length }),
  );
  const put = await fetch(ticket.uploadUrl, {
    method: 'PUT',
    body: new Uint8Array(body),
    headers: { 'x-ms-blob-type': 'BlockBlob', 'x-ms-blob-content-type': PDF },
  });
  expect(put.status).toBe(201);
  if (settle) expect(await uploads.inUploader(w1, applyKey, (u) => uploads.complete(u, ticket.fileId))).toBe('clean');
  return ticket.fileId;
}

type Form = { email: string; name?: string; cvFileId?: string | null; links?: string[]; applyKey?: string };
/** The server action's steps, in its order (submitApplication.ts); `account` is the candidate session's user or null. */
const apply = (jobId: string, form: Form, account: string | null, boom = false) =>
  site.inWorkspace(w1, async (ctx, workspace) => {
    const applyKey = form.applyKey ?? KEY;
    let cvHash: string | null = null;
    if (form.cvFileId) {
      cvHash = await uploads.cleanCvHash({ tx: ctx.tx, workspaceId: w1, userId: applyKey }, form.cvFileId);
      if (!cvHash) return 'cv_not_accepted' as const;
    }
    const { applicationId, personId } = await intake.receiveCareersApplication(ctx, {
      jobId,
      person: {
        displayName: form.name ?? 'Sara Al Qahtani',
        identifiers: [
          { type: 'email', value: form.email },
          ...(cvHash ? [{ type: 'cv_hash' as const, value: cvHash }] : []),
        ],
        synthetic: workspace.synthetic,
      },
      fileIds: form.cvFileId ? [form.cvFileId] : [],
      links: form.links ?? [],
      applicantConsented: true,
    });
    if (account) {
      const inTx = candidateAccountsIn(ctx.tx, () => NOW);
      await inTx.withAccount(account, async (a) => {
        const consent = await inTx.recordConsent(a, {
          purpose: 'apply_to_job',
          workspaceId: w1,
          jobId,
          textVersion: 'apply-to-job-v1',
        });
        await inTx.linkToWorkspace(a, {
          consentId: consent.id,
          workspaceId: w1,
          workspaceCandidateId: personId,
          reason: 'applied',
        });
      });
    }
    if (boom) throw new Error('boom');
    await createAudit(app, () => NOW).record(
      { tx: ctx.tx, workspaceId: w1, actor: { type: 'candidate', id: personId } },
      {
        action: 'application.received',
        subject: { type: 'application', id: applicationId },
        after: { jobId, source: 'careers_page' },
      },
    );
    return { applicationId, personId };
  });

const inbox = (jobId: string) => as((ctx) => intake.listNewApplications(ctx, jobId));

beforeAll(async () => {
  [pg, azurite] = await Promise.all([
    new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start(),
    new AzuriteContainer('mcr.microsoft.com/azure-storage/azurite:3.35.0')
      .withInMemoryPersistence()
      .withSkipApiVersionCheck()
      .start(),
  ]);
  admin = createDb(pg.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 3 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  intake = createIntake(
    workspaces,
    createCandidates(workspaces, () => NOW),
    jobs,
    displayNamesInWorkspace,
    audit,
    () => NOW,
  );
  reads = createApplyReads(app);
  site = createCandidateSite(app, audit);
  accounts = createCandidateAccounts(app, () => NOW);
  const sharedKey = new StorageSharedKeyCredential(azurite.getAccountName(), azurite.getAccountKey());
  const storage = new BlobServiceClient(azurite.getBlobEndpoint(), sharedKey);
  for (const name of ['uploads-quarantine', 'cvs', 'evidence']) await storage.createContainer(name);
  uploads = createApplyUploads({
    db: app,
    blobs: createBlobStore({ url: azurite.getBlobEndpoint(), sharedKey }),
    malwareScanning: false,
  });
  w1 = (
    await workspaces.createWorkspace({
      name: 'Demo Hiring Co',
      company: 'Demo Hiring Co',
      hiringFocus: 'AI',
      synthetic: true,
      creatorUserId: ALEX,
    })
  ).id;
  const create = (title: string, jobType: 'ai_llm_engineering' | 'qa_test_automation') =>
    as((ctx) => jobs.createJob(ctx, { title, jobType, description: `${title}, synthetic.`, synthetic: true }));
  sae = (await create('Senior AI Engineer', 'ai_llm_engineering')).id;
  qa = (await create('QA Automation Engineer', 'qa_test_automation')).id;
  await approved(sae, SAE_RUBRIC);
  await approved(qa, QA_RUBRIC);
  await as((ctx) => jobs.publishJob(ctx, sae, { publicDescriptor: 'A BNPL fintech' }));
  await as((ctx) => jobs.publishJob(ctx, qa, { publicDescriptor: 'A logistics platform' }));
  // The listings' slugs, as the candidate site reads them.
  const listed = await createPublicJobs(app).listPublicJobs();
  const slugOf = (title: string) => listed.find((j) => j.title === title)?.slug ?? '';
  saeSlug = slugOf('Senior AI Engineer');
  qaSlug = slugOf('QA Automation Engineer');
}, 240_000);

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await pg?.stop();
  await azurite?.stop();
});

describe('Feature: Apply for a job', () => {
  it('Scenario Outline: The work section asks for the two heaviest competencies, and no weight leaves the server', async () => {
    const saeTarget = await reads.findApplyTarget(saeSlug);
    expect(saeTarget?.competencyCount).toBe(6);
    expect(saeTarget?.competencies.map((c) => c.name)).toEqual([
      'LLM systems in production',
      'Retrieval and evaluation',
    ]);
    const qaTarget = await reads.findApplyTarget(qaSlug);
    expect(qaTarget?.competencies.map((c) => c.name)).toEqual([
      'Test automation design',
      'Defect finding and reporting',
    ]);
    expect(qaTarget?.competencies[0]).toEqual({
      name: 'Test automation design',
      evidenceExpected: 'Evidence for Test automation design',
    });
    expect(JSON.stringify(qaTarget?.competencies)).not.toMatch(/weight|%/i);
  });

  it('a slug no open job has gives nothing: an unknown one, and a job that was taken down', async () => {
    expect(await reads.findApplyTarget('no-such-job-000000000000')).toBeNull();
    await as((ctx) => jobs.unpublishJob(ctx, qa));
    expect(await reads.findApplyTarget(qaSlug)).toBeNull();
    await as((ctx) => jobs.publishJob(ctx, qa, { publicDescriptor: 'A logistics platform' }));
    expect(await reads.findApplyTarget(qaSlug)).not.toBeNull();
  });

  it('Scenario: Sending an application as a guest: it lands in the recruiter Inbox as "Careers page", read with the applicant\'s consent', async () => {
    const cv = await uploadCv(KEY, Buffer.from('%PDF-1.7\nsynthetic CV one\n'));
    const done = await apply(
      sae,
      {
        email: 'lina.haddad@example.com',
        name: 'Lina Haddad',
        cvFileId: cv,
        links: ['https://github.com/example/llm-eval-harness'],
      },
      null,
    );
    if (typeof done === 'string') throw new Error(done);
    const [row] = await inbox(sae);
    expect(row).toMatchObject({ applicationId: done.applicationId, displayName: 'Lina Haddad' });
    expect(row?.arrivals.map((a) => a.source)).toEqual(['careers_page']);
    // The worker reads an arrival with no batch only because the applicant consented.
    const { sourceId } = (
      await admin.execute<{ sourceId: string }>(
        sql`select id as "sourceId" from intake.application_source where application_id = ${done.applicationId}`,
      )
    )[0] ?? { sourceId: '' };
    const arrival = await withWorkspace(app, w1, (tx) => readApplicationSourceAsSystem(tx, w1, sourceId));
    expect(arrival).toMatchObject({
      batchId: null,
      consented: true,
      fileIds: [cv],
      links: ['https://github.com/example/llm-eval-harness'],
    });
    // The outbox event and the audit entry were written with it, and a guest has no consent or link row.
    expect(await count(`intake.outbox where payload->>'sourceId' = '${sourceId}'`)).toBe(1);
    expect(await count(`audit.entry where action = 'application.received' and actor_type = 'candidate'`)).toBe(1);
    expect([await count('candidate_accounts.consent'), await count('candidate_accounts.workspace_link')]).toEqual([
      0, 0,
    ]);
  });

  it('Scenario: A signed-in application links my account to that workspace only', async () => {
    const done = await apply(sae, { email: 'sara.alqahtani@example.com', name: 'Sara Al Qahtani' }, SARA);
    if (typeof done === 'string') throw new Error(done);
    const links = await accounts.withAccount(SARA, (ctx) => accounts.listMyWorkspaceLinks(ctx));
    expect(links).toEqual([
      expect.objectContaining({ workspaceId: w1, workspaceCandidateId: done.personId, reason: 'applied' }),
    ]);
    const [consent] = await admin.execute<{ purpose: string; job_id: string; withdrawn_at: Date | null }>(
      sql`select purpose, job_id, withdrawn_at from candidate_accounts.consent where account_id = ${SARA}`,
    );
    expect(consent).toEqual({ purpose: 'apply_to_job', job_id: sae, withdrawn_at: null });
    // No row of any table outside candidate_accounts holds the account id: not the person, application, source,
    // outbox event, audit entry nor file.
    const tables = await admin.execute<{ schema: string; name: string }>(sql`
      select n.nspname as schema, c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema', 'candidate_accounts')
        and n.nspname not like 'pg_%'`);
    const holding: string[] = [];
    for (const { schema, name } of tables)
      if (
        Number(
          (
            await admin.execute<{ n: string }>(
              sql`select count(*) as n from ${sql.identifier(schema)}.${sql.identifier(name)} t where row_to_json(t)::text like ${`%${SARA}%`}`,
            )
          )[0]?.n,
        ) > 0
      )
        holding.push(`${schema}.${name}`);
    expect(holding).toEqual([]);
  });

  it('Scenario: Applying twice to the same job: refused, with no duplicate application, source, event, consent or link', async () => {
    const before = [
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
      await count('candidate_accounts.consent'),
      await count('candidate_accounts.workspace_link'),
      await count('candidates.person'),
    ];
    await expect(apply(sae, { email: 'SARA.AlQahtani@example.com' }, SARA)).rejects.toMatchObject({
      code: 'already_applied',
    });
    expect([
      await count('intake.application'),
      await count('intake.application_source'),
      await count('intake.outbox'),
      await count('candidate_accounts.consent'),
      await count('candidate_accounts.workspace_link'),
      await count('candidates.person'),
    ]).toEqual(before);
    // The same person may apply to another job: one application per person and job.
    expect(await apply(qa, { email: 'sara.alqahtani@example.com' }, SARA)).toMatchObject({
      applicationId: expect.any(String),
    });
  });

  it('Scenario: the application, outbox event, consent and link commit together or not at all', async () => {
    const tables = [
      'intake.application',
      'intake.application_source',
      'intake.outbox',
      'candidates.person',
      'candidate_accounts.consent',
      'candidate_accounts.workspace_link',
    ];
    const before = await Promise.all(tables.map(count));
    await expect(
      apply(sae, { email: 'omar.rahman@example.com' }, '0190d4a2-0000-7000-8000-00000000c503', true),
    ).rejects.toThrow('boom');
    expect(await Promise.all(tables.map(count))).toEqual(before);
  });

  // SAFETY: mutation check: removed the applicantConsented check in receiveCareersApplication -> this test failed
  it('Scenario: Consent is required: intake refuses an application without it, writing nothing', async () => {
    const before = await count('intake.application');
    await site.inWorkspace(w1, (ctx) =>
      expect(
        intake.receiveCareersApplication(ctx, {
          jobId: sae,
          person: {
            displayName: 'Omar Rahman',
            identifiers: [{ type: 'email', value: 'omar.rahman@example.com' }],
            synthetic: true,
          },
          applicantConsented: false as never,
        }),
      ).rejects.toThrow(IntakeError),
    );
    expect(await count('intake.application')).toBe(before);
  });

  // SAFETY: mutation check: removed the uploadedBy check from findCleanUpload (files) -> this test failed (another form's CV was filed)
  it("Scenario: A CV that is not this form's clean upload is refused: a scan still pending, another form's, or not a CV", async () => {
    const pending = await uploadCv(KEY, Buffer.from('%PDF-1.7\nsynthetic CV pending\n'), false);
    const clean = await uploadCv(KEY, Buffer.from('%PDF-1.7\nsynthetic CV two\n'));
    const before = await count('intake.application');
    expect(await apply(sae, { email: 'a.pending@example.com', cvFileId: pending }, null)).toBe('cv_not_accepted');
    expect(await apply(sae, { email: 'a.other@example.com', cvFileId: clean, applyKey: OTHER_KEY }, null)).toBe(
      'cv_not_accepted',
    );
    expect(
      await apply(sae, { email: 'a.missing@example.com', cvFileId: '0190d4a2-0000-7000-8000-00000000f0ff' }, null),
    ).toBe('cv_not_accepted');
    expect(await count('intake.application')).toBe(before);
  });

  it('a form key may upload only a few CVs, so one key cannot fill storage', async () => {
    const key = '0190d4a2-0000-7000-8000-00000000a903';
    for (const n of [1, 2, 3]) await uploadCv(key, Buffer.from(`%PDF-1.7\nsynthetic CV key ${n}\n`));
    await expect(uploadCv(key, Buffer.from('%PDF-1.7\nsynthetic CV key 4\n'))).rejects.toMatchObject({
      code: 'too_many',
    });
  });

  it('Scenario: A workspace that takes no new work reads as a job no longer open', async () => {
    await admin.execute(sql`update workspaces.workspace set status = 'suspended' where id = ${w1}`);
    await expect(apply(sae, { email: 'a.suspended@example.com' }, null)).rejects.toThrow(WorkspacePausedError);
    await admin.execute(sql`update workspaces.workspace set status = 'active' where id = ${w1}`);
  });

  it('Scenario: Nobody is rejected on submission: every application starts at "new"', async () => {
    const stages = await admin.execute<{ stage: string }>(sql`select distinct stage from intake.application`);
    expect([...stages]).toEqual([{ stage: 'new' }]);
  });
});
