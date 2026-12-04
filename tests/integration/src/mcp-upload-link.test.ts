import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { uploadLinkWorkspace, type IntakeContract } from '@credalent/intake';
import { createIntake } from '@credalent/intake/composition';
import type { JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type Role, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-231: the CV upload link on real PostgreSQL as the non-owner aivera_app role. `addByLink` below is a copy of
// the web action's steps (apps/web/src/features/add-applicants/services/addApplicants.ts `addByLink`): use the link,
// then file the batch for its stored job, in one transaction; a test package may not import the app (AGENTS.md 9.4).
// Its file checks (linkCleanCvs) run in add-applicants.test.ts; here the CVs are opaque file ids. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const AYESHA = '0190d4a2-0000-7000-8000-00000000e241'; // admin of Meridian Talent
const ZAID = '0190d4a2-0000-7000-8000-00000000e242'; // Zaid Recruiter, recruiter of Meridian Talent
const HANA = '0190d4a2-0000-7000-8000-00000000e243'; // Hana Owner, hiring owner of Meridian Talent
const ALEX = '0190d4a2-0000-7000-8000-00000000e244'; // admin of Demo Hiring Co
const START = new Date('2026-12-04T09:00:00Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let meridian: string;
let demo: string;
let platform: string;
let other: string;
let clock = START;
let cv = 0;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, fn: (ctx: WorkspaceContext) => Promise<T>, workspaceId = meridian) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const issue = (userId = AYESHA, jobId = platform) => as(userId, (ctx) => intake.issueUploadLink(ctx, jobId));
const open = (token: string, userId = AYESHA) => as(userId, (ctx) => intake.openUploadLink(ctx, token));

/** The web action's steps: the link used, then its stored job's batch, in one transaction; null when refused. */
const addByLink = (token: string, cvs: number, userId = AYESHA) =>
  as(userId, async (ctx) => {
    const jobId = await intake.useUploadLink(ctx, token);
    if (!jobId) return null;
    return intake.receiveBatch(ctx, {
      jobId,
      rightToProcessConfirmed: true,
      wordingKey: 'import.rightToProcess.v1',
      arrivals: Array.from({ length: cvs }, () => ({
        person: {
          displayName: 'Unnamed applicant',
          identifiers: [{ type: 'cv_hash' as const, value: (++cv).toString(16).padStart(64, '0') }],
          synthetic: true,
        },
        source: 'linkedin' as const,
        fileIds: [crypto.randomUUID()],
      })),
    });
  });

const applicationsFor = async (jobId: string) =>
  (await admin.execute(sql`select 1 from intake.application where job_id = ${jobId}`)).length;

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 4 });
  const audit = createAudit(app, () => clock);
  workspaces = createWorkspaces(app, audit, () => clock);
  jobs = createJobs(workspaces, audit, () => clock);
  intake = createIntake(
    workspaces,
    createCandidates(workspaces, () => clock),
    jobs,
    displayNamesInWorkspace,
    audit,
    () => clock,
  );
  const workspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  const addMember = (workspaceId: string, userId: string, role: Role) =>
    withWorkspace(app, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${userId}, ${role}, 'active')`,
      ),
    );
  meridian = await workspace('Meridian Talent', AYESHA);
  demo = await workspace('Demo Hiring Co', ALEX);
  await addMember(meridian, ZAID, 'recruiter');
  await addMember(meridian, HANA, 'hiring_owner');
  const job = (title: string) =>
    as(
      AYESHA,
      async (ctx) =>
        (
          await jobs.createJob(ctx, {
            title,
            jobType: 'software_engineering',
            description: 'Synthetic.',
            synthetic: true,
          })
        ).id,
    );
  platform = await job('Platform Engineer');
  other = await job('Data Engineer');
});

afterAll(async () => {
  await Promise.all([app?.$client.end(), admin?.$client.end()]);
  await container?.stop();
});

describe('Feature: Supply CVs for a job through a one-time Credalent link', () => {
  it('Scenario: The tool returns a one-time link: only its hash is stored, bound to Ayesha, the workspace and the job', async () => {
    const { token, expiresAt } = await issue();
    expect(uploadLinkWorkspace(token)).toBe(meridian);
    expect(expiresAt).toEqual(new Date(START.getTime() + 30 * 60_000));
    const rows = await admin.execute<{ user_id: string; job_id: string; token_hash: string }>(
      sql`select user_id, job_id, token_hash from intake.upload_links where workspace_id = ${meridian}`,
    );
    expect(rows.at(-1)).toMatchObject({ user_id: AYESHA, job_id: platform });
    expect(JSON.stringify([...rows])).not.toContain(token.split('.')[1]);
    // Opening it uses nothing.
    expect(await open(token)).toBe(platform);
    expect(await open(token)).toBe(platform);
  });

  it("Scenario: Upload and add through the existing path: 12 CVs for the link's stored job, as one batch", async () => {
    const { token } = await issue();
    const before = await applicationsFor(platform);
    const batch = await addByLink(token, 12);
    expect(batch?.applications).toHaveLength(12);
    expect(await applicationsFor(platform)).toBe(before + 12);
    expect(await applicationsFor(other)).toBe(0);
    expect(await open(token)).toBeNull();
  });

  describe('Scenario Outline: The link works once, for its user, for 30 minutes', () => {
    // SAFETY: mutation check: dropped isNull(usedAt) from the upload link match -> this test failed (two batches)
    it('after a batch was confirmed with it: of two concurrent confirms only one adds its batch', async () => {
      const { token } = await issue();
      const before = await applicationsFor(platform);
      const results = await Promise.all([addByLink(token, 1), addByLink(token, 1)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await applicationsFor(platform)).toBe(before + 1);
      expect(await addByLink(token, 1)).toBeNull();
    });

    // SAFETY: mutation check: dropped gt(expiresAt, at) from the upload link match -> this test failed (opened)
    it('31 minutes after it was issued', async () => {
      const { token } = await issue();
      clock = new Date(START.getTime() + 31 * 60_000);
      try {
        expect(await open(token)).toBeNull();
        expect(await addByLink(token, 1)).toBeNull();
      } finally {
        clock = START;
      }
    });

    // SAFETY: mutation check: dropped eq(userId) from the upload link match -> this test failed (Zaid opened it)
    it('Zaid Recruiter, signed in, within 30 minutes', async () => {
      const { token } = await issue();
      expect(await open(token, ZAID)).toBeNull();
      expect(await addByLink(token, 1, ZAID)).toBeNull();
      // Still Ayesha's, unused.
      expect(await open(token)).toBe(platform);
    });

    it('a forged token', async () => {
      expect(await open(`${meridian}.forged_token_for_tests_only`)).toBeNull();
    });
  });

  it('a failed batch leaves the link unused: the use rolls back with it', async () => {
    const { token } = await issue();
    await expect(
      as(AYESHA, async (ctx) => {
        expect(await intake.useUploadLink(ctx, token)).toBe(platform);
        throw new Error('batch refused');
      }),
    ).rejects.toThrow('batch refused');
    expect(await open(token)).toBe(platform);
  });

  it('Scenario: A hiring owner cannot get a link', async () => {
    await expect(issue(HANA)).rejects.toThrow(ForbiddenError);
  });

  // SAFETY: mutation check: NO FORCE + DISABLE ROW LEVEL SECURITY on intake.upload_links -> this test failed
  it('the links are isolated by workspace: a raw read in another workspace sees none, and its member cannot use one', async () => {
    const { token } = await issue();
    const rows = await withWorkspace(app, demo, (tx) => tx.execute(sql`select id from intake.upload_links`));
    expect(rows).toHaveLength(0);
    expect(await open(token, ALEX).catch(() => 'refused')).toBe('refused');
    expect(await as(ALEX, (ctx) => intake.openUploadLink(ctx, token), demo)).toBeNull();
  });
});
