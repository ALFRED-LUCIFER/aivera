import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db, type Envelope } from '@credalent/db';
import { createConsumer, type Delivery, type Handler } from '@credalent/db/consumer';
import { inboxTable } from '@credalent/db/outbox';
import { DecisionsRecordedV1 } from '@credalent/decisions';
import { formatMetric, type InsightsContract } from '@credalent/insights';
import { createInsights, createInterviewHandlers, createShortlistHandler } from '@credalent/insights/composition';
import { InterviewCompletedV1, InterviewScheduledV1 } from '@credalent/interviews';
import { ForbiddenError, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { pgSchema } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-024 acceptance scenarios against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005).
// The read models are fed through the worker's consumer, as apps/backend/worker wires them; the other modules' reads
// (an interview's job, a pack's decisions) are stubbed, as the worker composes them from those modules.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin, creator of W1 (the demo workspace)
const ZAID = '0190d4a2-0000-7000-8000-000000002a1d'; // recruiter
const HASSAN = '0190d4a2-0000-7000-8000-0000000a55a0'; // hiring owner
const OMAR = '0190d4a2-0000-7000-8000-00000000a6e0'; // admin, creator of W2
const NOW = new Date('2026-11-17T08:00:00.000Z');
const SENIOR_AI = '0190d4a2-0000-7000-8000-0000000000b1';
const PRODUCT = '0190d4a2-0000-7000-8000-0000000000b2';

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let insights: InsightsContract;
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const metric = (userId: string, workspaceId: string, key: Parameters<InsightsContract['getMetric']>[1]) =>
  workspaces.withWorkspace({ userId }, workspaceId, (ctx) => insights.getMetric(ctx, key));

const uuid = () => crypto.randomUUID();
const envelope = (type: string, workspaceId: string, payload: unknown): Envelope => ({
  id: uuid(),
  type,
  workspaceId,
  payload,
  occurredAt: NOW.toISOString(),
  correlationId: null,
});

/** Delivers the envelope as Service Bus would to a consumer of `handlers`; returns the settlement. */
async function deliver(handlers: Handler<unknown>[], body: Envelope) {
  const settled: string[] = [];
  const delivery: Delivery = {
    body,
    deliveryCount: 1,
    complete: async () => void settled.push('complete'),
    abandon: async () => void settled.push('abandon'),
    deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
  };
  await createConsumer({ db: app, queue: 'assessment', handlers, now: () => NOW }).handle(delivery);
  return settled;
}

const interviewJobs = new Map<string, string>();
const interviewHandlers = createInterviewHandlers({
  scheduled: InterviewScheduledV1,
  completed: InterviewCompletedV1,
  interviewJobOf: async (_tx, _workspaceId, interviewId) => interviewJobs.get(interviewId) ?? null,
}) as Handler<unknown>[];

type Decided = { candidateId: string; decision: 'advance' | 'hold' | 'do_not_advance'; decidedAt: Date };
const packDecisions = new Map<string, Decided[]>();
const shortlistHandler = createShortlistHandler({
  event: DecisionsRecordedV1,
  decisionsOf: async (_tx, _workspaceId, packId) => packDecisions.get(packId) ?? [],
}) as Handler<unknown>;

/** Schedules (and, when `held`, completes) an interview on `jobId` in `workspaceId` through the consumer. */
async function interview(workspaceId: string, jobId: string, held: boolean) {
  const interviewId = uuid();
  interviewJobs.set(interviewId, jobId);
  const payload = { interviewId, applicationId: uuid() };
  await deliver(interviewHandlers, envelope('InterviewScheduled.v1', workspaceId, payload));
  if (held) await deliver(interviewHandlers, envelope('InterviewCompleted.v1', workspaceId, payload));
}

const count = async (table: string) =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(table)}`))[0]?.n);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  workspaces = createWorkspaces(
    app,
    createAudit(app, () => NOW),
  );
  insights = createInsights(workspaces);
  const newWorkspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  w1 = await newWorkspace('Demo Hiring Co', ALEX);
  w2 = await newWorkspace('Gulf Talent Partners', OMAR);
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values
        (${w1}, ${ZAID}, 'recruiter', 'active'), (${w1}, ${HASSAN}, 'hiring_owner', 'active')`,
    ),
  );
}, 120_000);

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: No data means no figure', () => {
  it('interviews per completed hire is not_yet_available and null before any hire', async () => {
    const reading = await metric(ZAID, w1, 'interviews_per_completed_hire');
    expect(reading.actual).toEqual({ basis: 'not_yet_available', value: null });
    expect(reading.projection).toEqual({ basis: 'not_yet_available', value: null });
  });
});

describe('Scenario: A baseline is never shown as the workspace result', () => {
  it('with none entered it is ~18, a baseline labelled illustrative', async () => {
    const { baseline } = await metric(ZAID, w1, 'interviews_per_completed_hire');
    expect(baseline).toEqual({ basis: 'baseline', value: 18, note: 'illustrative_baseline' });
    expect(formatMetric('interviews_per_completed_hire', baseline)).toBe('~18');
  });

  it("W2's own baseline is W2's alone", async () => {
    await admin.execute(sql`insert into insights.workspace_baseline values
      (${w2}, 'interviews_per_completed_hire', 22, 'Agency report 2025', ${OMAR}, ${NOW.toISOString()})`);
    expect((await metric(OMAR, w2, 'interviews_per_completed_hire')).baseline).toEqual({
      basis: 'baseline',
      value: 22,
      source: 'Agency report 2025',
    });
    expect((await metric(ZAID, w1, 'interviews_per_completed_hire')).baseline.value).toBe(18);
  });
});

describe('Scenario: A projection is labelled as an estimate', () => {
  it('rounds under way on two jobs, 19 interviews scheduled or held, project 9.5', async () => {
    for (let i = 0; i < 10; i++) await interview(w1, SENIOR_AI, i < 6);
    for (let i = 0; i < 9; i++) await interview(w1, PRODUCT, i < 3);
    const reading = await metric(ZAID, w1, 'interviews_per_completed_hire');
    expect(reading.projection).toEqual({ basis: 'projection', value: 9.5, sample: { n: 19, of: 2 } });
    expect(formatMetric('interviews_per_completed_hire', reading.projection)).toBe('9.5');
    expect(reading.actual.basis).toBe('not_yet_available');
  });
});

describe('Scenario: An observed value carries its sample', () => {
  it('9 submitted, 7 agreed to interview: 78%, observed, 7 of 9, small sample', async () => {
    const packId = uuid();
    const decisions = [...Array<'advance'>(7).fill('advance'), 'hold', 'do_not_advance'] as const;
    packDecisions.set(
      packId,
      decisions.map((decision) => ({
        candidateId: uuid(),
        decision,
        decidedAt: NOW,
      })),
    );
    expect(
      await deliver([shortlistHandler], envelope('DecisionsRecorded.v1', w1, { packId, jobId: SENIOR_AI })),
    ).toEqual(['complete']);
    const { actual } = await metric(ZAID, w1, 'shortlist_acceptance_rate');
    expect(actual).toEqual({ basis: 'observed', value: 7 / 9, sample: { n: 7, of: 9 }, note: 'small_sample' });
    expect(formatMetric('shortlist_acceptance_rate', actual)).toBe('78%');
  });
});

describe('Scenario: Metrics are per workspace', () => {
  it('W2 with 3 completed hires leaves the demo workspace not_yet_available', async () => {
    await admin.execute(sql`insert into insights.hire values
      (${w2}, ${uuid()}, ${SENIOR_AI}, ${NOW.toISOString()}), (${w2}, ${uuid()}, ${SENIOR_AI}, ${NOW.toISOString()}), (${w2}, ${uuid()}, ${PRODUCT}, ${NOW.toISOString()})`);
    await interview(w2, SENIOR_AI, true);
    const packId = uuid();
    packDecisions.set(packId, [{ candidateId: uuid(), decision: 'advance', decidedAt: NOW }]);
    await deliver([shortlistHandler], envelope('DecisionsRecorded.v1', w2, { packId, jobId: SENIOR_AI }));
    expect((await metric(ZAID, w1, 'interviews_per_completed_hire')).actual.basis).toBe('not_yet_available');
    expect((await metric(OMAR, w2, 'interviews_per_completed_hire')).actual).toEqual({
      basis: 'observed',
      value: 1 / 3,
      sample: { n: 1, of: 3 },
      note: 'small_sample',
    });
  });

  // SAFETY: mutation check: removed ENABLE, FORCE and the policy of insights.interview -> this test failed (W2 rows visible)
  it.each(['interview', 'hire', 'shortlist_decision', 'workspace_baseline'])(
    'row-level security hides W2 insights.%s from W1 with the repository filter removed',
    async (table) => {
      const rows = await withWorkspace(app, w1, (tx) =>
        tx.execute(sql`select * from ${sql.raw(`insights.${table}`)} where workspace_id = ${w2}`),
      );
      expect(rows).toHaveLength(0);
      expect(await count(`insights.${table} where workspace_id = '${w2}'`)).toBeGreaterThan(0);
    },
  );

  it('insights tables have row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; enabled: boolean; forced: boolean }>(sql`
      select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'insights' and c.relkind = 'r' order by 1`);
    expect(tables.map((t) => t.name)).toEqual([
      'hire',
      'inbox',
      'interview',
      'shortlist_decision',
      'workspace_baseline',
    ]);
    expect(tables.every((t) => t.enabled && t.forced)).toBe(true);
  });
});

describe('the read models are kept idempotently', () => {
  it('a redelivered interview or decision message counts once', async () => {
    const interviewId = uuid();
    interviewJobs.set(interviewId, PRODUCT);
    const scheduled = envelope('InterviewScheduled.v1', w1, { interviewId, applicationId: uuid() });
    const before = await count('insights.interview');
    await deliver(interviewHandlers, scheduled);
    await deliver(interviewHandlers, scheduled);
    expect(await count('insights.interview')).toBe(before + 1);

    const packId = uuid();
    packDecisions.set(packId, [{ candidateId: uuid(), decision: 'advance', decidedAt: NOW }]);
    const decided = envelope('DecisionsRecorded.v1', w1, { packId, jobId: PRODUCT });
    await deliver([shortlistHandler], decided);
    // A new message id for the same pack (an outbox resend) still writes each member once.
    await deliver([shortlistHandler], { ...decided, id: uuid() });
    expect(await count(`insights.shortlist_decision where pack_id = '${packId}'`)).toBe(1);
  });

  it('a completion arriving before its scheduling, or twice, keeps the first completion', async () => {
    const interviewId = uuid();
    interviewJobs.set(interviewId, PRODUCT);
    const payload = { interviewId, applicationId: uuid() };
    await deliver(interviewHandlers, envelope('InterviewCompleted.v1', w1, payload));
    await deliver(interviewHandlers, {
      ...envelope('InterviewCompleted.v1', w1, payload),
      occurredAt: '2026-12-01T00:00:00.000Z',
    });
    await deliver(interviewHandlers, envelope('InterviewScheduled.v1', w1, payload));
    const [row] = await admin.execute<{ completed_at: Date }>(
      sql`select completed_at from insights.interview where interview_id = ${interviewId}`,
    );
    expect(new Date(row?.completed_at ?? 0).toISOString()).toBe(NOW.toISOString());
  });

  // SAFETY: mutation check: createConsumer kept one handler per event type (Map of the last) -> this test failed
  it('every handler of one event type runs, each once per message id', async () => {
    const otherInbox = inboxTable(pgSchema('decisions'));
    const ran: string[] = [];
    const other: Handler<unknown> = {
      event: DecisionsRecordedV1 as Handler<unknown>['event'],
      inbox: otherInbox,
      consumer: 'test.decisions-recorded',
      handle: async () => void ran.push('other'),
    };
    const packId = uuid();
    packDecisions.set(packId, [{ candidateId: uuid(), decision: 'hold', decidedAt: NOW }]);
    const message = envelope('DecisionsRecorded.v1', w1, { packId, jobId: PRODUCT });
    expect(await deliver([other, shortlistHandler], message)).toEqual(['complete']);
    expect(await deliver([other, shortlistHandler], message)).toEqual(['complete']);
    expect(ran).toEqual(['other']);
    expect(await count(`insights.shortlist_decision where pack_id = '${packId}'`)).toBe(1);
  });
  // SAFETY: mutation check: ran every handler in one withWorkspace transaction -> this test failed (rows rolled back)
  it("one handler's failure keeps the other's work; the redelivery reruns only the one that failed", async () => {
    let fail = true;
    const flaky: Handler<unknown> = {
      event: DecisionsRecordedV1 as Handler<unknown>['event'],
      inbox: inboxTable(pgSchema('decisions')),
      consumer: 'test.flaky',
      handle: async () => {
        if (fail) throw new Error('synthetic outage');
      },
    };
    const packId = uuid();
    packDecisions.set(packId, [{ candidateId: uuid(), decision: 'advance', decidedAt: NOW }]);
    const message = envelope('DecisionsRecorded.v1', w1, { packId, jobId: PRODUCT });
    expect(await deliver([shortlistHandler, flaky], message)).toEqual(['abandon']);
    expect(await count(`insights.shortlist_decision where pack_id = '${packId}'`)).toBe(1);
    fail = false;
    expect(await deliver([shortlistHandler, flaky], message)).toEqual(['complete']);
    expect(await count(`decisions.inbox where message_id = '${message.id}'`)).toBe(1);
  });
});

describe('who reads metrics', () => {
  it('admins and recruiters read them; a hiring owner is refused, as they span every job', async () => {
    await expect(metric(ALEX, w1, 'shortlist_acceptance_rate')).resolves.toBeTruthy();
    await expect(metric(HASSAN, w1, 'shortlist_acceptance_rate')).rejects.toBeInstanceOf(ForbiddenError);
  });
});
