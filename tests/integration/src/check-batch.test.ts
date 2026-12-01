import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { type IntakeContract, type ReceiveBatchInput } from '@credalent/intake';
import { createIntake } from '@credalent/intake/composition';
import type { JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-102 "Check before adding" against real PostgreSQL, connected as the non-owner aivera_app role. The check is
// intake's `checkBatch` over the CVs' hashes, as the web action calls it once the files module re-read each clean CV
// (apps/web/src/features/add-applicants/services/linkCleanCvs.ts, whose unit test covers that step); confirming is
// `receiveBatch` with the save's key. Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const HUDA = '0190d4a2-0000-7000-8000-00000000d0da';
const NOW = new Date('2026-11-20T09:00:00.000Z');
const NOV_3 = new Date('2026-11-03T10:00:00.000Z');
const hash = (n: number) => n.toString(16).padStart(64, '0');
const SNEHA = hash(1);
const ANNA = hash(2);
// 48 CVs: 44 new people, Sneha's CV twice and Anna's twice, so 46 people after merging 2 duplicates.
const BATCH = [...Array.from({ length: 44 }, (_, i) => hash(100 + i)), SNEHA, ANNA, SNEHA, ANNA];

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let w1: string;
let w2: string;
let senior: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const newJob = (workspaceId: string, title: string, clientId?: string) =>
  as(
    ALEX,
    workspaceId,
    async (ctx) =>
      (
        await jobs.createJob(ctx, {
          title,
          jobType: 'ai_llm_engineering',
          description: `${title}, synthetic.`,
          synthetic: true,
          ...(clientId && { clientId }),
        })
      ).id,
  );
const confirm = (jobId: string, batchId: string, hashes = BATCH): ReceiveBatchInput => ({
  jobId,
  rightToProcessConfirmed: true,
  wordingKey: 'import.rightToProcess.v1',
  batchId,
  arrivals: hashes.map((value) => ({
    person: { displayName: 'Unnamed applicant', identifiers: [{ type: 'cv_hash', value }], synthetic: true },
    source: 'email',
    fileIds: [crypto.randomUUID()],
  })),
});
const count = async (query: ReturnType<typeof sql>) => Number((await admin.execute<{ n: string }>(query))[0]?.n);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  const candidates = createCandidates(workspaces, () => NOW);
  intake = createIntake(workspaces, candidates, jobs, displayNamesInWorkspace, audit, () => NOW);
  const newWorkspace = async (name: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
      .id;
  w1 = await newWorkspace('Gulf Talent Partners');
  w2 = await newWorkspace('Demo Hiring Co');
  await as(ALEX, w1, (ctx) => workspaces.setWorkspaceType(ctx, 'agency'));
  const falcon = await as(ALEX, w1, (ctx) => workspaces.addClient(ctx, 'Falcon Pay'));
  senior = await newJob(w1, 'Senior AI Engineer', falcon.id);
  const staff = await newJob(w1, 'Staff Backend Engineer');
  const payments = await newJob(w1, 'Senior Product Manager, Payments', falcon.id);
  // Background: Sneha Iyer and Anna Schmidt are on record from earlier CVs; Anna was submitted to Falcon Pay on 3 Nov.
  const known = async (jobId: string, value: string, name: string) => {
    const [first] = (
      await as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, confirm(jobId, crypto.randomUUID(), [value])))
    ).applications;
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`update candidates.person set display_name = ${name} where id = ${first?.personId ?? ''}`),
    );
    return first?.applicationId ?? '';
  };
  await known(staff, SNEHA, 'Sneha Iyer');
  const anna = await known(payments, ANNA, 'Anna Schmidt');
  await withWorkspace(app, w1, (tx) =>
    tx.execute(sql`update intake.application set submitted_to_client_at = ${NOV_3.toISOString()} where id = ${anna}`),
  );
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${HUDA}, 'hiring_owner', 'active')`,
    ),
  );
  await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: HUDA, jobId: senior }));
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

const onSenior = () => count(sql`select count(*) as n from intake.application where job_id = ${senior}`);

describe('Scenario: The check summarises the batch', () => {
  it('Anna shows her submission to Falcon Pay on 3 Nov, Sneha her other job, and the 44 others are new', async () => {
    const checks = await as(ALEX, w1, (ctx) => intake.checkBatch(ctx, { jobId: senior, cvHashes: BATCH }));
    expect(checks).toHaveLength(48);
    expect(checks.slice(0, 44).every((c) => c.personId === null)).toBe(true);
    const [sneha, anna, snehaAgain, annaAgain] = checks.slice(44);
    expect(sneha).toEqual({
      personId: expect.any(String),
      displayName: 'Sneha Iyer',
      onJob: false,
      alsoIn: ['Staff Backend Engineer'],
      submitted: null,
    });
    expect(anna).toMatchObject({
      displayName: 'Anna Schmidt',
      alsoIn: ['Senior Product Manager, Payments'],
      submitted: { client: 'Falcon Pay', at: NOV_3 },
    });
    // The same person as above each time: the dialog folds these into "46 people after merging 2 duplicates".
    expect([snehaAgain?.personId, annaAgain?.personId]).toEqual([sneha?.personId, anna?.personId]);
    expect(new Set(checks.map((c, i) => c.personId ?? BATCH[i])).size).toBe(46);
  });
});

describe('Scenario: Nothing is added until I confirm, then once', () => {
  it('the check adds nobody; confirming adds 46 with one audit entry; confirming again adds nobody', async () => {
    const before = await onSenior();
    const people = await count(sql`select count(*) as n from candidates.person`);
    await as(ALEX, w1, (ctx) => intake.checkBatch(ctx, { jobId: senior, cvHashes: BATCH }));
    expect([await onSenior(), await count(sql`select count(*) as n from candidates.person`)]).toEqual([before, people]);

    const batchId = crypto.randomUUID();
    await as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, confirm(senior, batchId)));
    expect(await onSenior()).toBe(before + 46);

    // Scenario: Confirming twice adds once.
    // SAFETY: mutation check: made receiveBatch ignore input.batchId (id: newId()) -> this test failed (resolved; a second batch, 48 more sources and a second audit entry)
    const sources = await count(sql`select count(*) as n from intake.application_source`);
    await expect(as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, confirm(senior, batchId)))).rejects.toMatchObject({
      code: 'batch_already_added',
    });
    expect(await onSenior()).toBe(before + 46);
    expect(await count(sql`select count(*) as n from intake.application_source`)).toBe(sources);
    const entries = await admin.execute<{ actor_id: string; occurred_at: string; after: Record<string, unknown> }>(
      sql`select actor_id, occurred_at, after from audit.entry where action = 'intake.batch_confirmed' and subject_id = ${batchId}`,
    );
    expect([...entries]).toEqual([
      {
        actor_id: ALEX,
        occurred_at: '2026-11-20 09:00:00+00',
        after: { jobId: senior, wordingVersion: 'v1', cvs: 48, people: 46 },
      },
    ]);
  });

  it('two confirms of one save at once add once: the second waits for the first, then adds nobody', async () => {
    // Two connections, so the second insert really waits on the first's uncommitted batch row.
    const two = createDb(urlFor('aivera_app'), { max: 2 });
    const audit = createAudit(two, () => NOW);
    const ws = createWorkspaces(two, audit);
    const jobsOnTwo = createJobs(ws, audit, () => NOW);
    const both = createIntake(
      ws,
      createCandidates(ws, () => NOW),
      jobsOnTwo,
      displayNamesInWorkspace,
      audit,
      () => NOW,
    );
    const job = await newJob(w1, 'QA Automation Engineer');
    const batchId = crypto.randomUUID();
    const hashes = [hash(500), hash(501)];
    const once = () =>
      ws.withWorkspace({ userId: ALEX }, w1, (ctx) => both.receiveBatch(ctx, confirm(job, batchId, hashes)));
    const results = await Promise.allSettled([once(), once()]);
    await two.$client.end();
    expect(results.map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    const refused = results.find((r) => r.status === 'rejected');
    expect(refused?.status === 'rejected' && refused.reason).toMatchObject({ code: 'batch_already_added' });
    expect(await count(sql`select count(*) as n from intake.application_source where batch_id = ${batchId}`)).toBe(2);
  });
});

describe('Scenario: A recruiter without access to the job', () => {
  it('a hiring owner, even one granted the job, is refused the check and the confirm, and nothing is added', async () => {
    const before = await onSenior();
    await expect(
      as(HUDA, w1, (ctx) => intake.checkBatch(ctx, { jobId: senior, cvHashes: [hash(600)] })),
    ).rejects.toThrow(ForbiddenError);
    await expect(
      as(HUDA, w1, (ctx) => intake.receiveBatch(ctx, confirm(senior, crypto.randomUUID(), [hash(600)]))),
    ).rejects.toThrow(ForbiddenError);
    expect(await onSenior()).toBe(before);
  });
});

describe('Scenario: Another workspace cannot read a batch', () => {
  it("W2 sees none of W1's import batches or applications with the repository filter removed", async () => {
    await as(ALEX, w1, (ctx) => intake.receiveBatch(ctx, confirm(senior, crypto.randomUUID(), [hash(700)])));
    // SAFETY: mutation check: `alter table intake.import_batches disable row level security` (as aivera_app is no owner, FORCE alone binds only the owner) -> this test failed (W1's batches read)
    const seen = await withWorkspace(app, w2, (tx) =>
      tx.execute<{ n: string }>(sql`select (select count(*) from intake.import_batches)
        + (select count(*) from intake.application) as n`),
    );
    expect(Number(seen[0]?.n)).toBe(0);
    expect(
      await count(sql`select count(*) as n from intake.import_batches where workspace_id = ${w1}`),
    ).toBeGreaterThan(0);
  });

  it("a W2 check of W1's job finds no job, and W1's people are not W2's", async () => {
    await expect(
      as(ALEX, w2, (ctx) => intake.checkBatch(ctx, { jobId: senior, cvHashes: [SNEHA] })),
    ).rejects.toMatchObject({ code: 'job_not_found' });
    const w2Job = await newJob(w2, 'Senior AI Engineer');
    const [check] = await as(ALEX, w2, (ctx) => intake.checkBatch(ctx, { jobId: w2Job, cvHashes: [SNEHA] }));
    expect(check?.personId).toBeNull();
  });
});
