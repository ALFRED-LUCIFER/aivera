import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type Role, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// AIV-P1-229: the module chain the MCP read tools stand on, on real PostgreSQL as the non-owner aivera_app role: a
// copy of the guards' steps (apps/web/src/server/mcp.ts: `mcpTool` opens the user's active workspace, refuses while
// ChatGPT and Claude are off there, then runs in its scoped transaction; `mcpSessionTool` opens none) and of get_job's
// stored-job lookup, over the workspaces and jobs contracts. The tools' own code, and the mutation checks on it, are in
// apps/web/src/features/mcp/services/{jobs,workspaces}.test.ts and apps/web/src/server/mcp.test.ts; the bearer token in
// mcp.test.ts here. Synthetic cast only (personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const AYESHA = '0190d4a2-0000-7000-8000-00000000e229'; // admin of Meridian Talent, recruiter in Gulf Talent Partners
const OMAR = '0190d4a2-0000-7000-8000-00000000e22a'; // Omar Agency, admin of Gulf Talent Partners
const HUDA = '0190d4a2-0000-7000-8000-00000000e22b'; // Huda Client, hiring owner granted Falcon Pay's jobs
const LINA = '0190d4a2-0000-7000-8000-00000000e22c'; // Lina Panel, interviewer granted Staff Backend Engineer
const ALEX = '0190d4a2-0000-7000-8000-00000000e22d'; // admin of Demo Hiring Co
const NADIA = '0190d4a2-0000-7000-8000-00000000e22e'; // Nadia Freelance, admin of her own workspace
const NOW = new Date('2026-12-04T09:00:00Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let meridian: string;
let gulf: string;
let demo: string;
let nadia: string;
let falconPay: string;
let productManager: string;
let staffBackend: string;
let designer: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

class ConnectorOff extends Error {}

/**
 * `mcpTool`'s chain for list_jobs and get_job: the user's active workspace, read server-side, its scoped transaction,
 * and the off refusal before anything is read when ChatGPT and Claude are off there (AIV-P1-227).
 */
async function asCaller<T>(userId: string, work: (ctx: WorkspaceContext) => Promise<T>): Promise<T> {
  const workspaceId = await workspaces.activeWorkspace(userId);
  if (!workspaceId) throw new ForbiddenError();
  return workspaces.withWorkspace({ userId }, workspaceId, async (ctx) => {
    if (!(await workspaces.getSettings(ctx)).connectorEnabled) throw new ConnectorOff();
    return work(ctx);
  });
}

/** Turns ChatGPT and Claude on or off in a workspace, as its admin does in Settings (AIV-P1-227). */
const connector = (adminId: string, workspaceId: string, enabled: boolean) =>
  workspaces.withWorkspace({ userId: adminId }, workspaceId, (ctx) =>
    workspaces.setConnector(ctx, { enabled, reason: 'Synthetic pilot test' }),
  );

/** get_job's `resource`: the stored job and its client, read in the caller's scope; none is refused. */
async function storedJob(ctx: WorkspaceContext, jobId: string) {
  const job = await jobs.getJob(ctx, jobId);
  if (!job) throw new ForbiddenError();
  return { jobId: job.id, clientId: job.clientId };
}

const titles = (userId: string) =>
  asCaller(userId, async (ctx) => (await jobs.listJobsForDesk(ctx)).map((job) => job.title));

const competency = (name: string, weightPercent: number, levelNeeded: number): Competency => ({
  name,
  evidenceExpected: 'Shipped work.',
  weightPercent,
  levelNeeded,
  type: 'mandatory',
  origin: 'added_by_recruiter',
});

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  const workspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  const addMember = (workspaceId: string, userId: string, role: Role) =>
    withWorkspace(app, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${userId}, ${role}, 'active')`,
      ),
    );
  const job = (workspaceId: string, userId: string, title: string, clientId: string | null = null) =>
    workspaces.withWorkspace({ userId }, workspaceId, (ctx) =>
      jobs.createJob(ctx, {
        title,
        jobType: 'software_engineering',
        description: 'Synthetic.',
        synthetic: true,
        clientId,
      }),
    );

  meridian = await workspace('Meridian Talent', AYESHA);
  gulf = await workspace('Gulf Talent Partners', OMAR);
  demo = await workspace('Demo Hiring Co', ALEX);
  nadia = await workspace('Nadia Freelance', NADIA);
  await job(meridian, AYESHA, 'Senior AI Engineer');
  designer = (
    await workspaces.withWorkspace({ userId: AYESHA }, meridian, (ctx) =>
      jobs.createJobWithDraftRubric(ctx, {
        title: 'Senior Product Designer',
        jobType: 'software_engineering',
        description: 'Synthetic.',
        synthetic: true,
        team: 'Design',
        location: 'Abu Dhabi',
        competencies: [competency('Interaction design', 60, 4), competency('Design systems', 40, 3)],
      }),
    )
  ).job.id;
  await job(demo, ALEX, 'QA Automation Engineer');

  await addMember(gulf, AYESHA, 'recruiter');
  await addMember(gulf, HUDA, 'hiring_owner');
  await addMember(gulf, LINA, 'interviewer');
  const clients = await workspaces.withWorkspace({ userId: OMAR }, gulf, async (ctx) => {
    await workspaces.setWorkspaceType(ctx, 'agency');
    return {
      falcon: await workspaces.addClient(ctx, 'Falcon Pay'),
      dune: await workspaces.addClient(ctx, 'Dune Logistics'),
    };
  });
  falconPay = clients.falcon.id;
  productManager = (await job(gulf, OMAR, 'Senior Product Manager, Payments', falconPay)).id;
  staffBackend = (await job(gulf, OMAR, 'Staff Backend Engineer', clients.dune.id)).id;
  await workspaces.withWorkspace({ userId: OMAR }, gulf, async (ctx) => {
    await workspaces.grantJobAccess(ctx, { userId: HUDA, clientId: falconPay });
    await workspaces.grantJobAccess(ctx, { userId: LINA, jobId: staffBackend });
  });
  // Background: ChatGPT and Claude are on in every workspace but Demo Hiring Co.
  await connector(AYESHA, meridian, true);
  await connector(OMAR, gulf, true);
  await connector(NADIA, nadia, true);
});

afterAll(async () => {
  await Promise.all([app?.$client.end(), admin?.$client.end()]);
  await container?.stop();
});

describe('Feature: Recruiters see their workspaces and jobs from ChatGPT or Claude', () => {
  it('Scenario: List workspaces and switch', async () => {
    // list_workspaces and switch_workspace are session tools: keyed on the user, in no workspace transaction.
    expect(await workspaces.activeWorkspace(AYESHA)).toBe(meridian);
    expect(
      (await workspaces.listMyWorkspaces(AYESHA)).map(({ id, name, role, connectorEnabled }) => ({
        id,
        name,
        role,
        connectorEnabled,
      })),
    ).toEqual([
      { id: meridian, name: 'Meridian Talent', role: 'admin', connectorEnabled: true },
      { id: gulf, name: 'Gulf Talent Partners', role: 'recruiter', connectorEnabled: true },
    ]);
    await workspaces.switchWorkspace({ userId: AYESHA }, gulf);
    expect(await titles(AYESHA)).toEqual(['Senior Product Manager, Payments', 'Staff Backend Engineer']);
    await workspaces.switchWorkspace({ userId: AYESHA }, meridian);
  });

  it('Scenario: Switching to a workspace she is not in is refused, and the active workspace is unchanged', async () => {
    await expect(workspaces.switchWorkspace({ userId: AYESHA }, demo)).rejects.toThrow(ForbiddenError);
    expect(await workspaces.activeWorkspace(AYESHA)).toBe(meridian);
    expect(await titles(AYESHA)).toEqual(['Senior AI Engineer', 'Senior Product Designer']);
  });

  it('Scenario: Empty state', async () => {
    expect(await titles(NADIA)).toEqual([]);
    expect(await workspaces.activeWorkspace(NADIA)).toBe(nadia);
  });

  it('Scenario: A hiring owner sees only granted jobs, with no client name', async () => {
    expect(await titles(HUDA)).toEqual(['Senior Product Manager, Payments']);
    // `clientName` reads clients for admins and recruiters only; the module refuses the others too.
    await expect(asCaller(HUDA, (ctx) => workspaces.listClients(ctx))).rejects.toThrow(ForbiddenError);
    expect((await asCaller(OMAR, (ctx) => workspaces.listClients(ctx))).map((c) => c.name)).toEqual([
      'Dune Logistics',
      'Falcon Pay',
    ]);
  });

  it('get_job authorises a hiring owner on the stored job: her granted one opens, another is refused', async () => {
    await expect(
      asCaller(HUDA, async (ctx) => workspaces.authorize(ctx, 'job.view', await storedJob(ctx, productManager))),
    ).resolves.toBeUndefined();
    await expect(
      asCaller(HUDA, async (ctx) => workspaces.authorize(ctx, 'job.view', await storedJob(ctx, staffBackend))),
    ).rejects.toThrow(ForbiddenError);
    // Her grant is on the client: only the stored job carries it, so the id from the chat alone is not enough.
    await expect(
      asCaller(HUDA, (ctx) => workspaces.authorize(ctx, 'job.view', { jobId: productManager })),
    ).rejects.toThrow(ForbiddenError);
    // Row-level security hides the ungranted job even with the repository's grant filter removed.
    const seen = await asCaller(HUDA, async ({ tx }) =>
      [...(await tx.execute<{ title: string }>(sql`select title from jobs.job`))].map((r) => r.title),
    );
    expect(seen).toEqual(['Senior Product Manager, Payments']);
  });

  it('an interviewer sees only the job she is granted', async () => {
    expect(await titles(LINA)).toEqual(['Staff Backend Engineer']);
    await expect(asCaller(LINA, (ctx) => storedJob(ctx, productManager))).rejects.toThrow(ForbiddenError);
    await expect(asCaller(LINA, (ctx) => workspaces.listClients(ctx))).rejects.toThrow(ForbiddenError);
  });

  it('Scenario: Show a job with its rubric status: a draft with its competencies', async () => {
    const shown = await asCaller(AYESHA, async (ctx) => ({
      job: await jobs.getJob(ctx, designer),
      versions: await jobs.listRubricVersions(ctx, designer),
    }));
    expect(shown.job).toMatchObject({ stage: 'defining_rubric', team: 'Design', location: 'Abu Dhabi' });
    expect(
      shown.versions?.map((v) => [v.status, v.competencies.map((c) => [c.name, c.weightPercent, c.levelNeeded])]),
    ).toEqual([
      [
        'draft',
        [
          ['Interaction design', 60, 4],
          ['Design systems', 40, 3],
        ],
      ],
    ]);
  });

  it('with ChatGPT and Claude off, the workspace tools still answer and the job tools read nothing', async () => {
    await connector(AYESHA, meridian, false);
    try {
      // list_workspaces: her memberships, Meridian shown off, read with no workspace transaction.
      expect((await workspaces.listMyWorkspaces(AYESHA)).map((w) => [w.name, w.connectorEnabled])).toEqual([
        ['Meridian Talent', false],
        ['Gulf Talent Partners', true],
      ]);
      // list_jobs and get_job: refused before anything is read.
      const read = vi.fn(async (ctx: WorkspaceContext) => jobs.listJobsForDesk(ctx));
      await expect(asCaller(AYESHA, read)).rejects.toThrow(ConnectorOff);
      await expect(asCaller(AYESHA, (ctx) => storedJob(ctx, designer))).rejects.toThrow(ConnectorOff);
      expect(read).not.toHaveBeenCalled();
      // switch_workspace: she moves to where it is on, and works there.
      await workspaces.switchWorkspace({ userId: AYESHA }, gulf);
      expect(await titles(AYESHA)).toEqual(['Senior Product Manager, Payments', 'Staff Backend Engineer']);
    } finally {
      await workspaces.switchWorkspace({ userId: AYESHA }, meridian);
      await connector(AYESHA, meridian, true);
    }
  });
});
