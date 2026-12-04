import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { CreateJobInput, JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-230: the preview-then-confirm mechanism under create_job_draft, on real PostgreSQL as the non-owner aivera_app
// role: a copy of `mcpWriteTool`'s steps (apps/web/src/server/mcp.ts) over the workspaces and jobs contracts. The
// migration, row-level security with FORCE, single use under concurrent confirms, the expiry on the injected clock, the
// user binding, the confirm in the job's transaction and its audit entry last. The tool's own code, and the mutation
// checks on it, are in apps/web/src/features/mcp/services/createJobDraft.test.ts. Synthetic cast only (personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const AYESHA = '0190d4a2-0000-7000-8000-00000000e231'; // admin of Meridian Talent
const ZAID = '0190d4a2-0000-7000-8000-00000000e232'; // Zaid Recruiter, recruiter of Meridian Talent
const ALEX = '0190d4a2-0000-7000-8000-00000000e233'; // admin of Demo Hiring Co
const TOOL = 'create_job_draft';
const START = new Date('2026-12-04T09:00:00Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let meridian: string;
let demo: string;
let clock = START;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const input = {
  title: 'Platform Engineer',
  jobTypeId: 'software_engineering',
  description: 'Synthetic platform role.',
};
const toJob = (i: typeof input): CreateJobInput => ({
  title: i.title,
  jobType: i.jobTypeId,
  description: i.description,
  synthetic: true,
});

/** `mcpWriteTool`'s preview: authorise, record the confirmation, change nothing else. */
const preview = (userId: string, args = input) =>
  as(userId, meridian, async (ctx) => {
    await workspaces.authorize(ctx, 'job.create');
    return workspaces.prepareConfirmation(ctx, TOOL, args);
  });

/** `mcpWriteTool`'s confirm and create_job_draft's apply, in one transaction: null when the confirmation does not match. */
const confirm = (userId: string, id: string, args = input, via = jobs) =>
  as(userId, meridian, async (ctx) => {
    await workspaces.authorize(ctx, 'job.create');
    if (!(await workspaces.useConfirmation(ctx, id, TOOL, args))) return null;
    return via.createJob(ctx, toJob(args), 'Claude');
  });

const titled = async (title: string) =>
  (await admin.execute(sql`select 1 from jobs.job where workspace_id = ${meridian} and title = ${title}`)).length;
// A raw read gives timestamps as text.
const at = (value: string | null | undefined) => (value ? new Date(value) : null);
const usedAt = async (id: string) =>
  at(
    (
      await admin.execute<{ used_at: string | null }>(
        sql`select used_at from workspaces.connector_confirmations where id = ${id}`,
      )
    )[0]?.used_at,
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 4 });
  audit = createAudit(app, () => clock);
  workspaces = createWorkspaces(app, audit, () => clock);
  jobs = createJobs(workspaces, audit, () => clock);
  const workspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  meridian = await workspace('Meridian Talent', AYESHA);
  demo = await workspace('Demo Hiring Co', ALEX);
  await withWorkspace(app, meridian, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${meridian}, ${ZAID}, 'recruiter', 'active')`,
    ),
  );
});

afterAll(async () => {
  await Promise.all([app?.$client.end(), admin?.$client.end()]);
  await container?.stop();
});

describe('Feature: Create a job from the assistant, and approve its scoring guide in Credalent', () => {
  it('Scenario: The first call previews and changes nothing but its confirmation', async () => {
    const id = await preview(AYESHA);
    expect(await titled('Platform Engineer')).toBe(0);
    const [row] = await admin.execute<{ user_id: string; tool: string; input_hash: string; expires_at: string }>(
      sql`select user_id, tool, input_hash, expires_at from workspaces.connector_confirmations where id = ${id}`,
    );
    // The member, the tool, a hash of the input (never the input) and 10 minutes on the injected clock.
    expect({ ...row, expires_at: at(row?.expires_at) }).toEqual({
      user_id: AYESHA,
      tool: TOOL,
      input_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      expires_at: new Date(START.getTime() + 600_000),
    });
  });

  it('Scenario: The confirm call creates the job, uses the confirmation and audits via the connector', async () => {
    const id = await preview(AYESHA);
    const job = await confirm(AYESHA, id);
    expect(job).toMatchObject({ title: 'Platform Engineer', stage: 'defining_rubric' });
    expect(await usedAt(id)).toEqual(START);
    // No scoring guide yet: get_job reads it as "Draft" until the draft, after the response, saves version 1.
    expect(await as(AYESHA, meridian, (ctx) => jobs.listRubricVersions(ctx, job?.id ?? ''))).toEqual([]);
    expect(await audit.listFor(meridian, { type: 'job', id: job?.id ?? '' })).toEqual([
      expect.objectContaining({
        action: 'job.created',
        actor: { type: 'user', id: AYESHA },
        after: { clientId: null, hiringOwnerUserId: null, via: 'connector', client: 'Claude' },
      }),
    ]);
  });

  describe('Scenario Outline: A confirmation that does not match changes nothing', () => {
    it('a different title', async () => {
      const id = await preview(AYESHA, { ...input, title: 'Data Engineer' });
      expect(await confirm(AYESHA, id, { ...input, title: 'Data Engineer II' })).toBeNull();
      expect(await titled('Data Engineer II')).toBe(0);
      expect(await usedAt(id)).toBeNull();
    });

    // SAFETY: mutation check: dropped isNull(usedAt) from useConfirmation -> this test failed (two jobs created)
    it('a confirmationId used once already: of two concurrent confirms only one creates the job', async () => {
      const args = { ...input, title: 'SRE Lead' };
      const id = await preview(AYESHA, args);
      const results = await Promise.all([confirm(AYESHA, id, args), confirm(AYESHA, id, args)]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await titled('SRE Lead')).toBe(1);
      expect(await confirm(AYESHA, id, args)).toBeNull();
    });

    // SAFETY: mutation check: dropped gt(expiresAt, at) from useConfirmation -> this test failed (job created)
    it('a confirmationId older than 10 minutes', async () => {
      const args = { ...input, title: 'QA Lead' };
      const id = await preview(AYESHA, args);
      clock = new Date(START.getTime() + 600_000);
      try {
        expect(await confirm(AYESHA, id, args)).toBeNull();
      } finally {
        clock = START;
      }
      expect(await titled('QA Lead')).toBe(0);
    });

    // SAFETY: mutation check: dropped eq(userId) from useConfirmation -> this test failed (job created for Zaid)
    it("another user's confirmationId", async () => {
      const args = { ...input, title: 'ML Engineer' };
      const id = await preview(AYESHA, args);
      expect(await confirm(ZAID, id, args)).toBeNull();
      expect(await titled('ML Engineer')).toBe(0);
      expect(await usedAt(id)).toBeNull();
    });
  });

  // The confirm runs in mcpTool's workspace transaction (ctx.tx), as the job's creation does.
  it('the confirmation is used in the job’s transaction, and the audit entry is its last write: a failed audit leaves both undone', async () => {
    const args = { ...input, title: 'Audit Last Engineer' };
    const id = await preview(AYESHA, args);
    const seen: unknown[] = [];
    const failing = createJobs(
      workspaces,
      {
        ...audit,
        record: async (ctx) => {
          const tx = (ctx as { tx: Db }).tx;
          const [row] = await tx.execute<{ jobs: number; used: number }>(sql`
            select (select count(*)::int from jobs.job where title = 'Audit Last Engineer') as jobs,
                   (select count(*)::int from workspaces.connector_confirmations where id = ${id} and used_at is not null) as used`);
          seen.push(row);
          throw new Error('audit unavailable');
        },
      },
      () => clock,
    );
    await expect(confirm(AYESHA, id, args, failing)).rejects.toThrow('audit unavailable');
    expect(seen).toEqual([{ jobs: 1, used: 1 }]);
    expect(await titled('Audit Last Engineer')).toBe(0);
    expect(await usedAt(id)).toBeNull();
    // Unused, so the person can still confirm it.
    expect(await confirm(AYESHA, id, args)).toMatchObject({ title: 'Audit Last Engineer' });
  });

  // SAFETY: mutation check: NO FORCE + DISABLE ROW LEVEL SECURITY on connector_confirmations -> this test failed
  it('Scenario: The confirmation table is isolated by workspace', async () => {
    await preview(AYESHA);
    // The repository's workspace filter removed: a raw read in Demo Hiring Co's scope.
    const rows = await withWorkspace(app, demo, (tx) =>
      tx.execute(sql`select id from workspaces.connector_confirmations`),
    );
    expect(rows).toHaveLength(0);
    // Nor can Alex use one of Meridian's by its id from Demo Hiring Co.
    const id = await preview(AYESHA, { ...input, title: 'Cross Workspace' });
    expect(
      await as(ALEX, demo, (ctx) => workspaces.useConfirmation(ctx, id, TOOL, { ...input, title: 'Cross Workspace' })),
    ).toBe(false);
  });
});
