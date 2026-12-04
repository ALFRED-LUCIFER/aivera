import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, newEnvelope, withWorkspace, type Db, type Envelope } from '@credalent/db';
import { createConsumer, type Delivery } from '@credalent/db/consumer';
import {
  EvidenceRequestFollowUpDueV1,
  EvidenceRequestSentV1,
  portalPath,
  type EvidenceContract,
} from '@credalent/evidence';
import { createEvidence, createFollowUpHandlers, createRequestOutcomeRecorder } from '@credalent/evidence/composition';
import { createNotifications, createReminderQueue } from '@credalent/notifications/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-040 against real PostgreSQL as aivera_app, with a fake clock and an in-memory Service Bus scheduler: the
// follow-up consumer on the evidence queue, through the same createConsumer the worker runs. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const OMAR = '0190d4a2-0000-7000-8000-00000000c003';
const SARA = '0190d4a2-0000-7000-8000-00000000c001';
const DANIEL = '0190d4a2-0000-7000-8000-00000000c004';
const ARJUN = '0190d4a2-0000-7000-8000-00000000c005';
const LAYLA = '0190d4a2-0000-7000-8000-00000000c006';
const HUDA = '0190d4a2-0000-7000-8000-00000000c007';
// AIV-P1-170: an applicant whose request email the notifications module reported as not delivered.
const SAMIR = '0190d4a2-0000-7000-8000-00000000c011';
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const COST = '0190d4a2-0000-7000-8000-0000000c0e02';
const SENT_ON = new Date('2026-11-10T09:00:00.000Z');
const DAY = 86_400_000;

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;
let evidence: EvidenceContract;
let consumer: ReturnType<typeof createConsumer>;
let w1: string;
// Omar's request, reminded twice and quiet after the first scenario.
let omar = '';
let clock = SENT_ON;
const now = () => clock;
/** The in-memory Service Bus: every scheduled message, in order. */
const scheduled: { queue: string; envelope: Envelope; at: Date }[] = [];

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(fn: (ctx: WorkspaceContext) => Promise<T>) => workspaces.withWorkspace({ userId: ALEX }, w1, fn);

const encryptionKey = randomBytes(32).toString('base64');
const notifications = createNotifications({ encryptionKey, origin: 'https://credalent.example', synthetic: true, now });

/** A request a person sent on 10 Nov: by email with their follow-up choice, or as a copied link (outbound off). */
const send = async (candidateId: string, how: { followUp: boolean } | 'link') => {
  await as((ctx) =>
    evidence.recordEvidence(ctx, {
      candidateId,
      source: {
        kind: 'cv',
        label: 'CV',
        url: null,
        blobFileId: null,
        capturedAt: SENT_ON,
        checkedAt: null,
        checkMethod: null,
      },
      items: [
        {
          excerpt: 'cut cost per request by 40%',
          excerptSpan: 'page 2',
          provenance: 'claim',
          strength: 'supporting',
          limit: 'Synthetic limit statement.',
          competencies: [{ jobId: JOB, competencyId: COST, level: 4 }],
        },
      ],
      synthetic: true,
    }),
  );
  const draft = await as((ctx) => evidence.createDraftRequest(ctx, { candidateId, jobId: JOB }));
  const message = 'Hi, could you share a dashboard export?';
  if (how === 'link')
    await as((ctx) => evidence.sendRequests(ctx, [{ requestId: draft.id, message, followUp: true, channel: 'link' }]));
  else
    await as((ctx) =>
      evidence.sendRequest(ctx, draft.id, { message, followUp: how.followUp }, ({ request, portalToken }) =>
        notifications.queueEmail(
          { tx: ctx.tx, workspaceId: ctx.workspaceId },
          {
            template: 'evidence-request',
            to: `candidate.${candidateId.slice(-4)}@example.com`,
            causedBy: request.id,
            sender: { name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo hiring' },
            data: {
              jobTitle: 'Senior AI Engineer',
              message,
              link: `https://credalent.example${portalPath(portalToken)}`,
              deleteUrl: 'https://credalent.example/l/delete/signed-token',
            },
          },
        ),
      ),
    );
  return draft.id;
};

const deliver = async (envelope: Envelope) => {
  const settled: string[] = [];
  const delivery: Delivery = {
    body: envelope,
    deliveryCount: 1,
    complete: async () => void settled.push('complete'),
    abandon: async () => void settled.push('abandon'),
    deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
  };
  await consumer.handle(delivery);
  expect(settled).toEqual(['complete']);
};

/** The relay's delivery of the request's EvidenceRequestSent.v1. */
const sentEvent = (requestId: string, candidateId: string) =>
  newEnvelope(EvidenceRequestSentV1, {
    workspaceId: w1,
    payload: { requestId, candidateId, jobId: JOB },
    occurredAt: clock,
  });

/** A new message for the request's slot: a retried schedule, or one forged past the policy. */
const dueAgain = (requestId: string, slot: number) =>
  newEnvelope(EvidenceRequestFollowUpDueV1, { workspaceId: w1, payload: { requestId, slot }, occurredAt: clock });

/** The request's scheduled slots, oldest first. */
const slotsOf = (requestId: string) =>
  scheduled.filter((s) => (s.envelope.payload as { requestId: string }).requestId === requestId);

/** Moves the clock to the slot's time and delivers it, as Service Bus would. */
const fire = async (slot: { envelope: Envelope; at: Date } | undefined) => {
  if (!slot) throw new Error('no slot scheduled');
  clock = slot.at;
  await deliver(slot.envelope);
};

const emails = async (requestId: string) =>
  (
    await withWorkspace(app, w1, (tx) =>
      tx.execute<{ template: string; recipient_hash: string }>(
        sql`select template, recipient_hash from notifications.message where caused_by = ${requestId} order by created_at, id`,
      ),
    )
  ).map((r) => ({ template: r.template, recipient: r.recipient_hash }));
const reminders = async (requestId: string) =>
  (await emails(requestId)).filter((e) => e.template === 'evidence-request-reminder').length;
const actions = async (requestId: string) =>
  (await audit.listFor(w1, { type: 'evidence_request', id: requestId })).map((e) => [e.action, e.actor.type, e.after]);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  audit = createAudit(app, now);
  workspaces = createWorkspaces(app, audit);
  evidence = createEvidence(workspaces, audit, now);
  w1 = (
    await workspaces.createWorkspace({
      name: 'Demo hiring',
      company: 'Demo hiring',
      hiringFocus: 'AI',
      synthetic: true,
      creatorUserId: ALEX,
    })
  ).id;
  consumer = createConsumer({
    db: app,
    queue: 'evidence',
    handlers: createFollowUpHandlers({
      scheduler: {
        schedule: async (queue, envelope, at) => String(scheduled.push({ queue, envelope, at })),
        cancel: async () => undefined,
      },
      ...createReminderQueue({ encryptionKey, now }),
      audit,
      now,
    }),
    now,
  });
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Feature: Automatic follow-ups and quiet candidates (AIV-P1-040)', () => {
  it('Scenario: Two reminders, then quiet', async () => {
    clock = SENT_ON;
    const id = await send(OMAR, { followUp: true });
    omar = id;
    await deliver(sentEvent(id, OMAR));
    const [first] = slotsOf(id);
    expect(first).toMatchObject({ queue: 'evidence', at: new Date(SENT_ON.getTime() + 2 * DAY) });
    expect(first?.envelope).toMatchObject({
      type: EvidenceRequestFollowUpDueV1.type,
      payload: { requestId: id, slot: 1 },
    });

    // 12 Nov: the first reminder, to the address the request went to, with the same cause.
    await fire(first);
    const [original, reminder] = await emails(id);
    expect(reminder).toEqual({ template: 'evidence-request-reminder', recipient: original?.recipient });
    // 14 Nov: the second.
    await fire(slotsOf(id)[1]);
    expect(await reminders(id)).toBe(2);
    expect(slotsOf(id)[2]?.at).toEqual(new Date(SENT_ON.getTime() + 6 * DAY));
    // 16 Nov: quiet, with its event, and what My desk shows: "Reminded automatically twice".
    await fire(slotsOf(id)[2]);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'quiet', followUpsSent: 2 });
    expect(await reminders(id)).toBe(2);
    expect(slotsOf(id)).toHaveLength(3);
    const quiet = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ n: number }>(
        sql`select count(*)::int as n from evidence.outbox where type = 'EvidenceRequestQuiet.v1' and payload->>'requestId' = ${id}`,
      ),
    );
    expect(quiet[0]?.n).toBe(1);
    expect(await actions(id)).toEqual([
      ['evidence_request.created', 'user', expect.anything()],
      ['evidence_request.sent', 'user', expect.anything()],
      ['evidence_request.reminded', 'system', { followUpsSent: 1, emailed: true }],
      ['evidence_request.reminded', 'system', { followUpsSent: 2, emailed: true }],
      ['evidence_request.quiet', 'system', { status: 'quiet', followUpsSent: 2 }],
    ]);
  });

  it('Scenario: An answer stops reminders', async () => {
    clock = SENT_ON;
    const id = await send(SARA, { followUp: true });
    await deliver(sentEvent(id, SARA));
    // Sara answers on the portal before the first reminder.
    await withWorkspace(app, w1, (tx) => createRequestOutcomeRecorder(now)(tx, w1, id, 'answered'));
    await fire(slotsOf(id)[0]);
    expect(await reminders(id)).toBe(0);
    expect(slotsOf(id)).toHaveLength(1);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'answered', followUpsSent: 0 });
  });

  // SAFETY: mutation check: `between 0 and 2` removed from request_follow_up_check -> this test failed (count 3 stored)
  it('Scenario: Never more than twice: a third slot sends nothing, and the database refuses a third reminder', async () => {
    // Omar's request was reminded twice. Back to waiting, a slot past the policy still sends nothing.
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`update evidence.request set status = 'opened' where id = ${omar}`),
    );
    await deliver(dueAgain(omar, 3));
    expect(() => dueAgain(omar, 4)).toThrow();
    expect(await reminders(omar)).toBe(2);
    expect(await as((ctx) => evidence.getRequest(ctx, omar))).toMatchObject({ status: 'quiet', followUpsSent: 2 });
    for (const change of [sql`follow_up_max_count = 3`, sql`follow_ups_sent = 3`])
      await expect(
        withWorkspace(app, w1, (tx) => tx.execute(sql`update evidence.request set ${change} where id = ${omar}`)),
      ).rejects.toThrow('request_follow_up_check');
  });

  it('Scenario: Follow-up off: no reminder is scheduled; the candidate who goes quiet is still flagged', async () => {
    clock = SENT_ON;
    const id = await send(DANIEL, { followUp: false });
    await deliver(sentEvent(id, DANIEL));
    const [only] = slotsOf(id);
    expect(only?.at).toEqual(new Date(SENT_ON.getTime() + 2 * DAY));
    await fire(only);
    expect(await reminders(id)).toBe(0);
    expect(slotsOf(id)).toHaveLength(1);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'quiet', followUpsSent: 0 });
  });

  it('Scenario: Outbound off (a copied link): never emailed, flagged quiet after two days', async () => {
    clock = SENT_ON;
    const id = await send(LAYLA, 'link');
    await deliver(sentEvent(id, LAYLA));
    await fire(slotsOf(id)[0]);
    expect(await emails(id)).toEqual([]);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'quiet', sentChannel: 'link' });
  });

  // SAFETY: mutation check: `eq(request.followUpsSent, slot - 1)` removed from markFollowUp -> this test failed (2 reminders)
  it('Scenario: Duplicate scheduled message: one reminder email', async () => {
    clock = SENT_ON;
    const id = await send(ARJUN, { followUp: true });
    await deliver(sentEvent(id, ARJUN));
    const slot = slotsOf(id)[0];
    await fire(slot);
    // The same message again (the inbox), and a second message for the same slot (a retried schedule).
    await fire(slot);
    await deliver(dueAgain(id, 1));
    expect(await reminders(id)).toBe(1);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ followUpsSent: 1 });
  });

  // SAFETY: mutation check: the `if (!emailed)` return removed from followUpDue -> this test failed (slot 2 scheduled)
  it('An email that was not delivered (AIV-P1-170) gets no reminder and ends the chain: never flagged quiet', async () => {
    clock = SENT_ON;
    const id = await send(HUDA, { followUp: true });
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`update notifications.message set status = 'bounced' where caused_by = ${id}`),
    );
    await deliver(sentEvent(id, HUDA));
    await fire(slotsOf(id)[0]);
    expect(await reminders(id)).toBe(0);
    expect((await actions(id)).at(-1)).toEqual([
      'evidence_request.reminded',
      'system',
      { followUpsSent: 1, emailed: false },
    ]);
    expect(slotsOf(id)).toHaveLength(1);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'sent' });
  });

  // SAFETY: mutation check: `|| found.deliveryFailedAt` removed from followUpDue -> this test failed (flagged quiet)
  it('A request recorded "Not delivered" (AIV-P1-170) is never flagged quiet, even with follow-up off', async () => {
    clock = SENT_ON;
    const id = await send(SAMIR, { followUp: false });
    await withWorkspace(app, w1, (tx) =>
      tx.execute(
        sql`update evidence.request set delivery_failure = 'bounced', delivery_failed_at = ${SENT_ON.toISOString()} where id = ${id}`,
      ),
    );
    await deliver(sentEvent(id, SAMIR));
    await fire(slotsOf(id)[0]);
    expect(await as((ctx) => evidence.getRequest(ctx, id))).toMatchObject({
      status: 'sent',
      deliveryFailure: 'bounced',
    });
    expect((await actions(id)).map(([action]) => action)).not.toContain('evidence_request.quiet');
  });
});
