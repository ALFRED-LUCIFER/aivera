import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type Role, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// AIV-P1-233 and AIV-P1-234 add get_ranking's and get_candidate_evidence's policy (`evidence.matrix` on the stored job) and
// the guard's `connector.tool_called` entry, last in the tool's transaction.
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
let audit: AuditContract;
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
  audit = createAudit(app, () => NOW);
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

/** `mcpTool`'s chain for get_ranking: the stored job, then `authorize('evidence.matrix', job)`. */
const mayRank = (userId: string, jobId: string) =>
  asCaller(userId, async (ctx) => workspaces.authorize(ctx, 'evidence.matrix', await storedJob(ctx, jobId)));

/** The guard's entry, as `mcpTool` writes it after the handler (apps/web/src/server/mcp.ts). */
const toolCalled = (ctx: WorkspaceContext, jobId: string, count: number) =>
  audit.record(
    { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
    {
      action: 'connector.tool_called',
      subject: { type: 'job', id: jobId },
      after: { count, tool: 'get_ranking', client: 'Claude' },
    },
  );
const entries = (jobId: string) =>
  asCaller(OMAR, async (ctx) =>
    (await audit.listFor(gulf, { type: 'job', id: jobId }, { tx: ctx.tx })).filter(
      (e) => e.action === 'connector.tool_called',
    ),
  );

describe('Feature: The ranking and evidence tools (AIV-P1-233, AIV-P1-234)', () => {
  it('Scenario Outline: Who may see the ranking: a granted hiring owner yes, an interviewer and an ungranted job no', async () => {
    await expect(mayRank(OMAR, staffBackend)).resolves.toBeUndefined();
    await expect(mayRank(HUDA, productManager)).resolves.toBeUndefined();
    await expect(mayRank(HUDA, staffBackend)).rejects.toThrow(ForbiddenError);
    // Interviewers see the candidates they interview, never a ranking: granted the job, still refused.
    await expect(asCaller(LINA, (ctx) => storedJob(ctx, staffBackend))).resolves.toMatchObject({ jobId: staffBackend });
    await expect(mayRank(LINA, staffBackend)).rejects.toThrow(ForbiddenError);
  });

  // SAFETY: mutation check: dropped 'connector.tool_called' from migration 0053's check -> this test and the next failed
  it('Scenario: The call is audited: the database accepts connector.tool_called (audit migration 0053)', async () => {
    await asCaller(OMAR, (ctx) => toolCalled(ctx, staffBackend, 20));
    expect(await entries(staffBackend)).toEqual([
      expect.objectContaining({
        actor: { type: 'user', id: OMAR },
        after: { count: 20, tool: 'get_ranking', client: 'Claude' },
      }),
    ]);
  });

  it('the entry commits or rolls back with the call: a call that fails after it leaves none', async () => {
    await expect(
      asCaller(OMAR, async (ctx) => {
        await toolCalled(ctx, productManager, 5);
        throw new Error('the response failed after the audit');
      }),
    ).rejects.toThrow('the response failed');
    expect(await entries(productManager)).toEqual([]);
  });
});

/** A seeded evidence source's id (AIV-P1-246). */
const sourceId = (n: number) => `0190d4a2-0000-7000-8000-00000000e30${n}`;

describe('Feature: get_job_progress counts the evidence reads still running (AIV-P1-246)', () => {
  const C1 = '0190d4a2-0000-7000-8000-00000000d246';
  const C2 = '0190d4a2-0000-7000-8000-00000000d247';
  const OTHER = '0190d4a2-0000-7000-8000-00000000d248';
  let evidence: EvidenceContract;

  beforeAll(async () => {
    evidence = createEvidence(workspaces, audit, () => NOW);
    // Meridian Talent's sources: C1's repository and document reads pending, C2's link read pending and its repository
    // read finished, and a pending read of a candidate not asked about.
    await withWorkspace(app, meridian, async (tx) => {
      const source = (n: number, candidateId: string, kind: string) =>
        tx.execute(sql`insert into evidence.source
            (id, workspace_id, candidate_id, kind, label, captured_at, synthetic, created_at)
          values (${sourceId(n)}, ${meridian}, ${candidateId}, ${kind}, 'Synthetic', ${NOW.toISOString()}, true, ${NOW.toISOString()})`);
      const repository = async (n: number, candidateId: string, status: string) => {
        await source(n, candidateId, 'repository');
        await tx.execute(sql`insert into evidence.repository_read (workspace_id, source_id, candidate_id, url, emails, status)
          values (${meridian}, ${sourceId(n)}, ${candidateId}, ${`https://github.com/synthetic-credalent-example/repo-${n}`}, '{}', ${status})`);
      };
      await repository(1, C1, 'pending');
      await repository(2, C2, 'read');
      await repository(3, OTHER, 'pending');
      await source(4, C1, 'document');
      await tx.execute(sql`insert into evidence.document_read (workspace_id, source_id, candidate_id, status)
        values (${meridian}, ${sourceId(4)}, ${C1}, 'pending')`);
      await source(5, C2, 'shipped_product');
      await tx.execute(sql`insert into evidence.link_read (workspace_id, source_id, candidate_id, url, status)
        values (${meridian}, ${sourceId(5)}, ${C2}, 'https://write-up.credalent.example/a', 'pending')`);
    });
  });

  it("Scenario: Progress while CVs are read: the job's candidates' pending repository, document and link reads", async () => {
    expect(await asCaller(AYESHA, (ctx) => evidence.countPendingReads(ctx, designer, [C1, C2]))).toBe(3);
    expect(await asCaller(AYESHA, (ctx) => evidence.countPendingReads(ctx, designer, []))).toBe(0);
  });

  // SAFETY: mutation check: ALTER POLICY repository_read_tenant_isolation USING (true) -> this test failed (1, not 0)
  it('Scenario: Counts stay in the workspace, even with the repository filter removed', async () => {
    // The store's count without its `workspace_id` filter, in Demo Hiring Co's scope: row-level security alone.
    const [row] = await withWorkspace(app, demo, async (tx) => [
      ...(await tx.execute(sql`select
          (select count(*) from evidence.repository_read where candidate_id in (${C1}, ${C2}) and status = 'pending')
        + (select count(*) from evidence.document_read where candidate_id in (${C1}, ${C2}) and status = 'pending')
        + (select count(*) from evidence.link_read where candidate_id in (${C1}, ${C2}) and status = 'pending') as n`)),
    ]);
    expect(Number(row?.n)).toBe(0);
    // And through the contract, as Demo Hiring Co's admin naming Meridian Talent's candidates.
    const counted = await workspaces.withWorkspace({ userId: ALEX }, demo, (ctx) =>
      evidence.countPendingReads(ctx, designer, [C1, C2]),
    );
    expect(counted).toBe(0);
  });
});
