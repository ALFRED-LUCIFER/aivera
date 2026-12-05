import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { DecisionsContract } from '@credalent/decisions';
import { createClientShares, createDecisions, createPackReminderSweep } from '@credalent/decisions/composition';
import { createEvidence } from '@credalent/evidence/composition';
import { createIntake } from '@credalent/intake/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import type { NotificationsContract } from '@credalent/notifications';
import { createNotifications, createReminderQueue } from '@credalent/notifications/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces, workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// AIV-P1-268: sending a shortlist in Simple mode against real PostgreSQL as the non-owner aivera_app role (ADR-004,
// ADR-005): the answer-by day, "Undo send" (links revoked and emails cancelled in one transaction, audited last) and
// the worker's one automatic reminder. Synthetic cast only (docs/00-product/personas.md, epic #958's mapping).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const OMAR = '0190d4a2-0000-7000-8000-00000000a6e0'; // admin of Gulf Talent Partners
const LAYLA = '0190d4a2-0000-7000-8000-0000000011a1'; // recruiter
const TARIQ = '0190d4a2-0000-7000-8000-0000000071a9'; // admin of another workspace
/** Saturday 5 December 2026, 11:20 in Asia/Dubai. */
const SENT = new Date('2026-12-05T07:20:00.000Z');
/** Wednesday 9 December 2026, 00:10 in Asia/Dubai: the answer-by day (Tue 8 Dec) is over. */
const SWEEP = new Date('2026-12-08T20:10:00.000Z');
const HUDA = { name: 'Huda Client', email: 'huda@example.com' };
const SENDER = { name: 'Layla Haddad', shortName: 'Layla', email: 'layla.haddad@example.com', workspace: 'GTP' };

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let decisions: DecisionsContract;
let notifications: NotificationsContract;
let sweep: () => Promise<{ workspaces: number; reminded: number }>;
let clock = SENT;
let w1: string;
let w2: string;
let jobId: string;
let priya: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const now = () => clock;

/** A new pack of Priya, as each send makes one. */
const newPack = () =>
  as(LAYLA, w1, (ctx) =>
    decisions.createPack(ctx, {
      reason: 'Sent to the client as a shortlist',
      jobId,
      name: 'Shortlist for Falcon Pay',
      members: [{ candidateId: priya }],
    }),
  );

/**
 * "Send to Huda" as the web action makes it: the link with its answer-by day and reminder, and the email queued not
 * before 30 seconds later. `email: false` is sending off (OUTBOUND): no email, as the pilot.
 */
async function send({ remind = true, email = true, packId }: { remind?: boolean; email?: boolean; packId?: string }) {
  const pack = packId ?? (await newPack()).packId;
  const { links } = await as(LAYLA, w1, (ctx) =>
    decisions.sharePack(
      ctx,
      {
        packId: pack,
        recipients: [{ ...HUDA, view: { members: [{ candidateId: priya, name: 'Priya Nair', match: 82 }] } }],
        answerBy: '2026-12-08',
        remind,
      },
      email
        ? async (share, token) => {
            await notifications.queueEmail(
              { tx: ctx.tx, workspaceId: w1 },
              {
                template: 'pack-shared',
                to: share.clientEmail,
                causedBy: share.id,
                sender: SENDER,
                notBefore: new Date(share.sharedAt.getTime() + 30_000),
                data: {
                  jobTitle: 'QA Automation Engineer',
                  count: 1,
                  competencies: 1,
                  expiresAt: share.expiresAt,
                  link: `https://credalent.example/share/${token}`,
                  answerBy: '2026-12-08',
                },
              },
            );
          }
        : undefined,
    ),
  );
  const [link] = links;
  if (!link) throw new Error('No link was made');
  return { packId: pack, shareId: link.shareId, token: link.token };
}

const undo = (packId: string) =>
  as(LAYLA, w1, (ctx) =>
    decisions.undoSend(ctx, packId, (shareId) => notifications.cancelQueued({ tx: ctx.tx, workspaceId: w1 }, shareId)),
  );

const emails = (causedBy: string) =>
  admin.execute<{ template: string; status: string }>(
    sql`select template, status from notifications.message where caused_by = ${causedBy} order by created_at`,
  );
const shareRow = async (shareId: string) =>
  (
    await admin.execute<{
      answer_by: string | null;
      remind: boolean;
      revoked_at: Date | null;
      reminder_sent_at: Date | null;
    }>(
      sql`select answer_by::text, remind, revoked_at, reminder_sent_at from decisions.pack_share where id = ${shareId}`,
    )
  )[0];
/** The audit actions written in the transaction that wrote `action` for the pack, oldest first. */
const auditsWith = async (packId: string) =>
  (
    await admin.execute<{ action: string }>(
      sql`select action from audit.entry where after->>'packId' = ${packId} or subject_id = ${packId}
        order by occurred_at, id`,
    )
  ).map((r) => r.action);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  const audit = createAudit(app, now);
  workspaces = createWorkspaces(app, audit);
  const jobs = createJobs(workspaces, audit, now);
  const intake = createIntake(workspaces, createCandidates(workspaces, now), jobs, displayNamesInWorkspace, audit, now);
  const evidence = createEvidence(workspaces, audit, now);
  const assessment = createAssessment(workspaces, audit, jobs, now);
  decisions = createDecisions(workspaces, jobs, assessment, audit, now);
  const encryptionKey = randomBytes(32).toString('base64');
  notifications = createNotifications({ encryptionKey, origin: 'https://credalent.example', synthetic: true, now });
  const newWorkspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'QA', synthetic: true, creatorUserId })).id;
  w1 = await newWorkspace('Gulf Talent Partners', OMAR);
  w2 = await newWorkspace('Harbour Talent', TARIQ);
  sweep = createPackReminderSweep({
    db: app,
    audit,
    reminders: createReminderQueue({ encryptionKey, now }),
    workspaceIds: async () => [w1, w2],
    timeZone: 'Asia/Dubai',
    now,
  });
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LAYLA}, 'recruiter', 'active')`,
    ),
  );
  ({ id: jobId } = await as(OMAR, w1, (ctx) =>
    jobs.createJob(ctx, {
      title: 'QA Automation Engineer',
      jobType: 'qa_test_automation',
      description: 'QA Automation Engineer, synthetic.',
      synthetic: true,
    }),
  ));
  await as(OMAR, w1, async (ctx) => {
    const saved = await jobs.saveRubric(ctx, jobId, {
      successStatement: 'Keeps releases safe.',
      competencies: [
        {
          name: 'Automated test suites',
          evidenceExpected: 'A test suite',
          weightPercent: 100,
          levelNeeded: 3,
          type: 'mandatory',
          origin: 'from_description',
        },
      ],
    });
    const submitted = await jobs.submitRubric(ctx, saved.id);
    await jobs.approveRubric(ctx, submitted.id, submitted.revision);
  });
  const rubric = await withWorkspace(app, w1, (tx) => createApprovedRubricReads().approvedRubric(tx, w1, jobId));
  if (!rubric) throw new Error('No approved rubric');
  priya = await as(OMAR, w1, async (ctx) => {
    const { personId } = await intake.receiveApplication(ctx, {
      jobId,
      person: {
        displayName: 'Priya Nair',
        identifiers: [{ type: 'email', value: 'priya.nair@example.com' }],
        synthetic: true,
      },
      source: 'careers_page',
    });
    await evidence.recordEvidence(ctx, {
      candidateId: personId,
      source: {
        kind: 'document',
        label: 'Test plan',
        url: null,
        blobFileId: null,
        capturedAt: SENT,
        checkedAt: SENT,
        checkMethod: 'Reference call',
      },
      items: [
        {
          excerpt: 'Synthetic test suite',
          excerptSpan: null,
          provenance: 'corroborated',
          strength: 'strong',
          limit: 'Synthetic.',
          competencies: [{ jobId, competencyId: rubric.competencies[0]?.id ?? '', level: 4 }],
        },
      ],
      synthetic: true,
    });
    await assessment.assessCandidate(ctx, {
      candidateId: personId,
      jobId,
      rubric: { versionId: rubric.id, competencies: rubric.competencies },
      evidence: await evidence.listEvidenceForCandidate(ctx, personId, jobId),
    });
    return personId;
  });
}, 180_000);

beforeEach(() => {
  clock = SENT;
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Feature: Send the shortlist to the client in Simple mode', () => {
  it('Scenario: Send: one link with answer-by 2026-12-08, one email not before 11:20:30, and pack.shared audited last', async () => {
    const { packId, shareId } = await send({});
    expect(await shareRow(shareId)).toMatchObject({ answer_by: '2026-12-08', remind: true, revoked_at: null });
    expect(await emails(shareId)).toEqual([{ template: 'pack-shared', status: 'queued' }]);
    const [event] = await admin.execute<{ next_attempt_at: Date }>(
      sql`select o.next_attempt_at from notifications.outbox o join notifications.message m
        on o.payload->>'messageId' = m.id::text where m.caused_by = ${shareId}`,
    );
    expect(new Date(String(event?.next_attempt_at))).toEqual(new Date('2026-12-05T07:20:30.000Z'));
    expect((await auditsWith(packId)).at(-1)).toBe('pack.shared');
  });

  it('refuses a reminder with no answer-by day, storing nothing', async () => {
    const { packId } = await newPack();
    await expect(
      as(LAYLA, w1, (ctx) =>
        decisions.sharePack(ctx, {
          packId,
          recipients: [{ ...HUDA, view: { members: [{ candidateId: priya }] } }],
          remind: true,
        }),
      ),
    ).rejects.toThrow();
    const [row] = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from decisions.pack_share where pack_id = ${packId}`,
    );
    expect(row?.n).toBe(0);
  });
});

describe('Scenario: Undo send within 30 seconds', () => {
  it('revokes the link, cancels the queued email and audits pack.share_undone last, with who and when', async () => {
    const { packId, shareId, token } = await send({});
    clock = new Date(SENT.getTime() + 10_000);
    await expect(undo(packId)).resolves.toEqual({ undone: 1 });
    expect(new Date(String((await shareRow(shareId))?.revoked_at))).toEqual(clock);
    expect(await emails(shareId)).toEqual([{ template: 'pack-shared', status: 'cancelled' }]);
    const [entry] = await admin.execute<{ actor_id: string; occurred_at: Date; after: Record<string, unknown> }>(
      sql`select actor_id, occurred_at, after from audit.entry where action = 'pack.share_undone'
        and after->>'shareId' = ${shareId}`,
    );
    expect({ ...entry, occurred_at: new Date(String(entry?.occurred_at)) }).toEqual({
      actor_id: LAYLA,
      occurred_at: clock,
      after: { jobId, shareId },
    });
    expect((await auditsWith(packId)).at(-1)).toBe('pack.share_undone');
    // Never delivered: the reminder of a cancelled email reaches no one either.
    clock = SWEEP;
    await sweep();
    expect(await emails(shareId)).toEqual([{ template: 'pack-shared', status: 'cancelled' }]);
    expect(token).toHaveLength(43);
  });

  it('after 30 seconds it is refused and nothing changes: the link stays live and its email queued', async () => {
    const { packId, shareId } = await send({});
    clock = new Date(SENT.getTime() + 30_000);
    await expect(undo(packId)).rejects.toThrow('can no longer be taken back');
    expect((await shareRow(shareId))?.revoked_at).toBeNull();
    expect(await emails(shareId)).toEqual([{ template: 'pack-shared', status: 'queued' }]);
  });

  // SAFETY: mutation check: made cancelQueued return true whatever it found -> this test failed (the link was revoked)
  it('an email already sent cannot be taken back: the whole undo rolls back', async () => {
    const { packId, shareId } = await send({});
    await admin.execute(sql`update notifications.message set status = 'sent' where caused_by = ${shareId}`);
    clock = new Date(SENT.getTime() + 5_000);
    await expect(undo(packId)).rejects.toThrow('can no longer be taken back');
    expect((await shareRow(shareId))?.revoked_at).toBeNull();
    const [row] = await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from audit.entry where action = 'pack.share_undone' and after->>'shareId' = ${shareId}`,
    );
    expect(row?.n).toBe(0);
  });
});

/** Everything a send writes, counted across the database. */
const everything = async () =>
  (
    await admin.execute<{ packs: number; notes: number; links: number; emails: number; audits: number }>(sql`
      select (select count(*)::int from decisions.pack) as packs,
        (select count(*)::int from decisions.pack_note) as notes,
        (select count(*)::int from decisions.pack_share) as links,
        (select count(*)::int from notifications.message) as emails,
        (select count(*)::int from audit.entry) as audits`)
  )[0];

describe('Scenario Outline: the send fails', () => {
  it('nothing is stored or queued: no pack, note, link, email or audit entry', async () => {
    const before = await everything();
    // As "Send to Huda" runs it (apps/web sendShortlist.ts): pack, note and links in one transaction, and the email
    // queue failing on the link.
    await expect(
      as(LAYLA, w1, async (ctx) => {
        const { packId } = await decisions.createPack(ctx, {
          reason: 'Sent to the client as a shortlist',
          jobId,
          name: 'Shortlist for Falcon Pay',
          members: [{ candidateId: priya }],
        });
        await decisions.setPackNote(ctx, packId, 'One click on each tells me who to book.');
        await decisions.sharePack(
          ctx,
          { packId, recipients: [{ ...HUDA, view: { members: [{ candidateId: priya }] } }], answerBy: '2026-12-08' },
          async () => {
            throw new Error('queue down');
          },
        );
      }),
    ).rejects.toThrow('queue down');
    expect(await everything()).toEqual(before);
  });
});

describe('Undo send and the email send never interleave', () => {
  // SAFETY: mutation check: removed `.for('update')` from cancelQueued's read -> this test failed (the undo went through
  // while the email was being sent)
  it('an undo that waits on a send in progress finds the email sent and changes nothing', async () => {
    const { packId, shareId } = await send({});
    clock = new Date(SENT.getTime() + 5_000);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: isLocked, resolve: locked } = Promise.withResolvers<void>();
    // The worker's send, as createEmailHandler runs it: the row locked, sent, then marked.
    const sending = withWorkspace(app, w1, async (tx) => {
      await tx.execute(sql`select id from notifications.message where caused_by = ${shareId} for update`);
      locked();
      await held;
      await tx.execute(sql`update notifications.message set status = 'sent' where caused_by = ${shareId}`);
    });
    await isLocked;
    const undoing = undo(packId);
    // The undo is waiting on the lock: let the send finish.
    await new Promise((resolve) => setTimeout(resolve, 300));
    release();
    await sending;
    await expect(undoing).rejects.toThrow('can no longer be taken back');
    expect((await shareRow(shareId))?.revoked_at).toBeNull();
    expect(await emails(shareId)).toEqual([{ template: 'pack-shared', status: 'sent' }]);
  });
});

const reminders = async (shareId: string) =>
  (await emails(shareId)).filter((e) => e.template === 'pack-reminder').length;
const reminded = async (shareId: string) =>
  (
    await admin.execute<{ actor_type: string; after: Record<string, unknown> }>(
      sql`select actor_type, after from audit.entry where action = 'pack.share_reminded'
        and after->>'shareId' = ${shareId}`,
    )
  ).map(({ actor_type, after }) => ({ actor_type, after }));

describe('Scenario Outline: The automatic reminder is sent once, only when due', () => {
  // SAFETY: mutation check: removed `share.reminderSentAt === null` from reminderDue -> this test failed (the second run
  // hit the one-reminder index and threw)
  it('on, Huda has not answered: one pack-reminder is queued and pack.share_reminded audited; a second run adds none', async () => {
    const { shareId } = await send({});
    clock = new Date('2026-12-08T19:50:00.000Z');
    await sweep();
    expect(await reminders(shareId)).toBe(0);
    clock = SWEEP;
    await sweep();
    await sweep();
    expect(await reminders(shareId)).toBe(1);
    expect(new Date(String((await shareRow(shareId))?.reminder_sent_at))).toEqual(SWEEP);
    expect(await reminded(shareId)).toEqual([{ actor_type: 'system', after: { jobId, shareId } }]);
  });

  it('on, Huda has answered: nothing is queued', async () => {
    const { shareId, token } = await send({});
    const shares = createClientShares({
      db: app,
      audit: createAudit(app, now),
      workspaceActive: workspaceActiveAsSystem,
      now,
    });
    await expect(shares.respond(token, [{ candidateId: priya, choice: 'interview' }])).resolves.toMatchObject({
      status: 'sent',
    });
    clock = SWEEP;
    await sweep();
    expect(await reminders(shareId)).toBe(0);
  });

  // SAFETY: mutation check: replaced `shareState(share, now) === 'active'` with an expiry-only check in reminderDue ->
  // this test failed (the revoked link was reminded)
  it('on, the link was revoked: nothing is queued', async () => {
    const { shareId } = await send({});
    await as(LAYLA, w1, (ctx) => decisions.revokeShare(ctx, shareId));
    clock = SWEEP;
    await sweep();
    expect(await reminders(shareId)).toBe(0);
  });

  it('off, Huda has not answered: nothing is queued', async () => {
    const { shareId } = await send({ remind: false });
    clock = SWEEP;
    await sweep();
    expect(await reminders(shareId)).toBe(0);
  });

  it('on, outbound email is off (pilot): no email was queued, so no reminder is', async () => {
    const { shareId } = await send({ email: false });
    clock = SWEEP;
    await sweep();
    expect(await emails(shareId)).toEqual([]);
    expect((await shareRow(shareId))?.reminder_sent_at).toBeNull();
  });
});

describe('Workspace isolation of the new columns', () => {
  it('RLS alone: in W2 with no WHERE clause no W1 answer-by, reminder or undo row comes back', async () => {
    await send({});
    const rows = await withWorkspace(app, w2, (tx) =>
      tx.execute(sql`select answer_by, remind, reminder_sent_at from decisions.pack_share`),
    );
    expect(rows).toHaveLength(0);
  });

  it('the app role may set reminder_sent_at but never rewrite the answer-by day or the reminder choice', async () => {
    const { shareId } = await send({});
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`update decisions.pack_share set answer_by = '2026-12-31' where id = ${shareId}`),
      ),
    ).rejects.toThrow(/42501/);
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`update decisions.pack_share set remind = false where id = ${shareId}`),
      ),
    ).rejects.toThrow(/42501/);
  });
});
