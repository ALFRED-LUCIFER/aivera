import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { calendarDay, paceOf } from '@credalent/insights';
import { JobError, type CreateJobInput, type JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// My desk's facts from the jobs module (AIV-P2-016 to AIV-P2-018) against real PostgreSQL as the non-owner aivera_app
// role: when a job's stage changed and when it closed, its next deadline, and how long a rubric has waited. The pace
// rule itself is insights' (unit-tested); the desk composes these reads in the web app. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of both workspaces
const RANA = '0190d4a2-0000-7000-8000-0000000052aa'; // recruiter in Demo
const TZ = 'Asia/Dubai';

let now = new Date('2026-11-01T06:00:00.000Z');
const daysLater = (n: number) => (now = new Date(now.getTime() + n * 86_400_000));

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let demo: string;
let other: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const job = (title: string): CreateJobInput => ({
  title,
  jobType: 'software_engineering',
  description: `${title}, synthetic demo job.`,
  synthetic: true,
});
const competencies = [60, 40].map((weightPercent, i) => ({
  name: `Competency ${i + 1}`,
  evidenceExpected: 'A repository',
  weightPercent,
  levelNeeded: 4,
  type: 'mandatory' as const,
  origin: 'from_description' as const,
}));
const saveRubric = (jobId: string) =>
  as(RANA, demo, (ctx) => jobs.saveRubric(ctx, jobId, { successStatement: 'Ships.', competencies }));
const deskJob = async (jobId: string) =>
  (await as(RANA, demo, (ctx) => jobs.listJobsForDesk(ctx))).find((j) => j.id === jobId);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  const audit = createAudit(app, () => now);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => now);
  const create = async (name: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
      .id;
  demo = await create('Demo');
  other = await create('Other');
  await withWorkspace(app, demo, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${RANA}, 'recruiter', 'active')`,
    ),
  );
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('AIV-P2-018: days in stage, the next deadline and the pace', () => {
  let staffBackend: string;

  it('a new job is in its first stage since it was created, with no deadline', async () => {
    staffBackend = (await as(RANA, demo, (ctx) => jobs.createJob(ctx, job('Staff Backend Engineer')))).id;
    expect(await deskJob(staffBackend)).toMatchObject({
      stage: 'defining_rubric',
      createdAt: now,
      stageChangedAt: now,
      closedAt: null,
      nextDeadline: null,
    });
  });

  it('Scenario: Pace updates when the blocker clears: the stage records when it changed', async () => {
    const created = now;
    const version = await saveRubric(staffBackend);
    expect(
      paceOf(
        { stage: 'defining_rubric', rubricApproved: false, daysInStage: 0, openRequests: 0, deadline: null },
        calendarDay(now, TZ),
      ).pace,
    ).toBe('blocked');
    daysLater(6);
    await as(RANA, demo, (ctx) => jobs.approveRubric(ctx, version.id));
    await as(RANA, demo, (ctx) => jobs.changeStage(ctx, staffBackend, 'collecting_evidence'));
    const moved = await deskJob(staffBackend);
    expect(moved).toMatchObject({ stage: 'collecting_evidence', createdAt: created, stageChangedAt: now });
    expect(moved?.rubric.approved).toBe(true);
  });

  it('the deadline is set from the job page, audited by name only, and cleared again', async () => {
    await as(RANA, demo, (ctx) =>
      jobs.updateJobDetails(ctx, staffBackend, {
        title: 'Staff Backend Engineer',
        description: 'Staff Backend Engineer, synthetic demo job.',
        location: null,
        nextDeadline: { on: '2026-11-20', kind: 'shortlist' },
      }),
    );
    expect((await deskJob(staffBackend))?.nextDeadline).toEqual({ on: '2026-11-20', kind: 'shortlist' });
    const [entry] = await withWorkspace(app, demo, async (tx) => [
      ...(await tx.execute<{ after: { changed: string } }>(
        sql`select after from audit.entry where action = 'job.details_updated' order by occurred_at desc limit 1`,
      )),
    ]);
    expect(entry?.after).toEqual({ changed: 'nextDeadline' });

    // Leaving the deadline out keeps it.
    await as(RANA, demo, (ctx) =>
      jobs.updateJobDetails(ctx, staffBackend, {
        title: 'Staff Backend Engineer',
        description: 'Staff Backend Engineer, synthetic demo job.',
        location: 'Riyadh, hybrid',
      }),
    );
    expect((await deskJob(staffBackend))?.nextDeadline).toEqual({ on: '2026-11-20', kind: 'shortlist' });
  });

  it('refuses a day that does not exist, and the database refuses a day without its kind', async () => {
    await expect(
      as(RANA, demo, (ctx) =>
        jobs.updateJobDetails(ctx, staffBackend, {
          title: 'Staff Backend Engineer',
          description: '',
          location: null,
          nextDeadline: { on: '2026-02-30', kind: 'shortlist' },
        }),
      ),
    ).rejects.toThrow(JobError);
    await expect(
      as(RANA, demo, ({ tx }) =>
        tx.execute(sql`update jobs.job set next_deadline_kind = null where id = ${staffBackend}`),
      ),
    ).rejects.toThrow();
  });

  it('closing records when; reopening clears it and starts the stage again', async () => {
    daysLater(2);
    await as(RANA, demo, (ctx) => jobs.closeJob(ctx, staffBackend, 'Filled internally'));
    expect(await deskJob(staffBackend)).toMatchObject({ stage: 'closed', closedAt: now, stageChangedAt: now });
    daysLater(1);
    await as(RANA, demo, (ctx) => jobs.reopenJob(ctx, staffBackend, 'Hiring again'));
    expect(await deskJob(staffBackend)).toMatchObject({
      stage: 'collecting_evidence',
      closedAt: null,
      stageChangedAt: now,
    });
  });
});

describe('AIV-P2-017: how long a rubric has waited', () => {
  it('a draft waits since it was made; one sent waits since it was sent', async () => {
    const designer = (await as(RANA, demo, (ctx) => jobs.createJob(ctx, job('Senior Product Designer')))).id;
    const made = now;
    const version = await saveRubric(designer);
    expect(
      (await as(RANA, demo, (ctx) => jobs.listRubricsToApprove(ctx))).find((r) => r.jobId === designer),
    ).toMatchObject({
      since: made,
    });
    daysLater(3);
    await as(RANA, demo, (ctx) => jobs.submitRubric(ctx, version.id));
    expect(
      (await as(RANA, demo, (ctx) => jobs.listRubricApprovals(ctx))).find((r) => r.jobId === designer),
    ).toMatchObject({
      status: 'awaiting_approval',
      sentAt: now,
    });
    expect((await as(RANA, demo, (ctx) => jobs.listRubricsToApprove(ctx))).map((r) => r.jobId)).not.toContain(designer);
  });
});

describe('AIV-P2-016 Scenario: Counts never cross workspaces', () => {
  // SAFETY: mutation check: dropped `eq(job.workspaceId, workspaceId)` from jobWhere in the jobs repository and ran
  // `alter policy job_tenant_isolation on jobs.job using (true)` -> this test failed (Other's 9 jobs were listed); the
  // filter dropped alone -> it passed, row-level security held (ADR-005's two layers)
  it("another workspace's 9 open jobs never reach this desk's jobs in play, or its closed count", async () => {
    for (let i = 1; i <= 9; i++) await as(ALEX, other, (ctx) => jobs.createJob(ctx, job(`Other job ${i}`)));
    const closed = (await as(ALEX, other, (ctx) => jobs.createJob(ctx, job('Other closed job')))).id;
    await as(ALEX, other, (ctx) => jobs.closeJob(ctx, closed, 'Filled'));
    const listed = await as(RANA, demo, (ctx) => jobs.listJobsForDesk(ctx));
    expect(listed.map((j) => j.title).toSorted()).toEqual(['Senior Product Designer', 'Staff Backend Engineer']);
    expect(listed.filter((j) => j.closedAt)).toEqual([]);
  });
});

describe('AIV-P2-017 and AIV-P2-018: empty desks and an interviewer', () => {
  it('Scenario: Empty queues: a new workspace has no jobs, nothing to approve and nothing waiting on others', async () => {
    const fresh = (
      await workspaces.createWorkspace({
        name: 'Fresh',
        company: 'Fresh',
        hiringFocus: 'AI',
        synthetic: true,
        creatorUserId: ALEX,
      })
    ).id;
    expect(await as(ALEX, fresh, (ctx) => jobs.listJobsForDesk(ctx))).toEqual([]);
    expect(await as(ALEX, fresh, (ctx) => jobs.listRubricsToApprove(ctx))).toEqual([]);
    expect(await as(ALEX, fresh, (ctx) => jobs.listRubricApprovals(ctx))).toEqual([]);
  });

  it('Scenario: An interviewer has no scoring guide to approve, whatever the workspace holds', async () => {
    const LINA = '0190d4a2-0000-7000-8000-0000000000b1';
    await withWorkspace(app, demo, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${LINA}, 'interviewer', 'active')`,
      ),
    );
    await saveRubric((await as(RANA, demo, (ctx) => jobs.createJob(ctx, job('Data Engineer')))).id);
    // The recruiter has a draft to approve in the same workspace, so the empty answer is the role's.
    expect((await as(RANA, demo, (ctx) => jobs.listRubricsToApprove(ctx))).length).toBeGreaterThan(0);
    expect(await as(LINA, demo, (ctx) => jobs.listRubricsToApprove(ctx))).toEqual([]);
  });
});

describe('AIV-P2-017 Scenario: An item leaves the queue when it is done', () => {
  const HEAD = '0190d4a2-0000-7000-8000-0000000052ef'; // hiring owner of the job below
  it('sent for approval it leaves the recruiter queue for waiting on others; approved by its owner it reads Done', async () => {
    await withWorkspace(app, demo, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${HEAD}, 'hiring_owner', 'active')`,
      ),
    );
    const owned = (
      await as(RANA, demo, (ctx) => jobs.createJob(ctx, { ...job('Staff Data Engineer'), hiringOwnerUserId: HEAD }))
    ).id;
    const version = await saveRubric(owned);
    const toApprove = async () => (await as(RANA, demo, (ctx) => jobs.listRubricsToApprove(ctx))).map((r) => r.jobId);
    const approval = async () =>
      (await as(RANA, demo, (ctx) => jobs.listRubricApprovals(ctx))).find((r) => r.jobId === owned);
    expect(await toApprove()).toContain(owned);
    expect(await approval()).toBeUndefined();
    await as(RANA, demo, (ctx) => jobs.submitRubric(ctx, version.id));
    expect(await toApprove()).not.toContain(owned);
    expect(await approval()).toMatchObject({ status: 'awaiting_approval', hiringOwnerUserId: HEAD });
    await as(HEAD, demo, (ctx) => jobs.approveRubric(ctx, version.id));
    expect(await toApprove()).not.toContain(owned);
    expect(await approval()).toMatchObject({ status: 'approved' });
  });
});
