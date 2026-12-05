import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { AiUnavailable, createAiClient, fakeProvider, memoryTokenBudget, type AiClient } from '@credalent/ai';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, uuidv7, withWorkspace, type Db } from '@credalent/db';
import { createConsumer, type Delivery, type Handler } from '@credalent/db/consumer';
import {
  EvidenceError,
  portalPath,
  type EvidenceContract,
  type RecordEvidenceInput,
  type RequestOutcome,
} from '@credalent/evidence';
import {
  createEvidence,
  createNotDeliveredHandler,
  createRequestOutcomeRecorder,
  EVIDENCE_QUEUE,
} from '@credalent/evidence/composition';
import { EmailNotDeliveredV1 } from '@credalent/notifications';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createNotifications } from '@credalent/notifications/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-037 against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005). Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const SARA = '0190d4a2-0000-7000-8000-00000000c001';
const HESSA = '0190d4a2-0000-7000-8000-00000000c002';
const OMAR = '0190d4a2-0000-7000-8000-00000000c003';
const DANIEL = '0190d4a2-0000-7000-8000-00000000c004';
const ARJUN = '0190d4a2-0000-7000-8000-00000000c005';
const LAYLA = '0190d4a2-0000-7000-8000-00000000c006';
const HUDA = '0190d4a2-0000-7000-8000-00000000c007';
const LINA = '0190d4a2-0000-7000-8000-00000000a1e2';
const PRIYA = '0190d4a2-0000-7000-8000-00000000c008';
const YOUSSEF = '0190d4a2-0000-7000-8000-00000000c009';
const MARIA = '0190d4a2-0000-7000-8000-00000000c00a';
const PAOLO = '0190d4a2-0000-7000-8000-00000000c00b';
const NADIA = '0190d4a2-0000-7000-8000-00000000c00c';
const KARIM = '0190d4a2-0000-7000-8000-00000000c00d';
// Three more applicants with drafts for the Evidence page's bulk send (AIV-P1-107).
const EVIDENCE_PAGE = [
  '0190d4a2-0000-7000-8000-00000000c00e',
  '0190d4a2-0000-7000-8000-00000000c00f',
  '0190d4a2-0000-7000-8000-00000000c010',
];
// AIV-P1-170: applicants whose request email is not delivered, and a hiring owner.
const SAMIR = '0190d4a2-0000-7000-8000-00000000c011';
const RANA = '0190d4a2-0000-7000-8000-00000000c012';
const ZAID = '0190d4a2-0000-7000-8000-00000000c013';
const HANA = '0190d4a2-0000-7000-8000-00000000a1e3';
const NOW = new Date('2026-11-20T09:00:00.000Z');
// Opaque ids of the jobs module: Senior AI Engineer and three of its competencies.
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const LLM = '0190d4a2-0000-7000-8000-0000000c0e01';
const COST = '0190d4a2-0000-7000-8000-0000000c0e02';
const ARABIC = '0190d4a2-0000-7000-8000-0000000c0e03';

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;
let evidence: EvidenceContract;
// The system's path (the follow-up worker, the portal): a workspace-scoped transaction with no member.
const recordOutcome = (workspaceId: string, requestId: string, outcome: RequestOutcome) =>
  withWorkspace(app, workspaceId, (tx) => createRequestOutcomeRecorder(() => NOW)(tx, workspaceId, requestId, outcome));
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId: ALEX }, workspaceId, fn);

const record = (
  candidateId: string,
  excerpt: string,
  provenance: 'claim' | 'awaiting-defence' | 'corroborated',
  competencyId: string,
): RecordEvidenceInput => ({
  candidateId,
  source: {
    kind: provenance === 'corroborated' ? 'repository' : 'cv',
    label: provenance === 'corroborated' ? 'checkout-e2e' : 'CV',
    url: provenance === 'corroborated' ? 'https://code.credalent.example/hessa/checkout-e2e' : null,
    blobFileId: null,
    capturedAt: new Date('2026-11-10T08:00:00.000Z'),
    checkedAt: null,
    checkMethod: null,
  },
  items: [
    {
      excerpt,
      excerptSpan: provenance === 'corroborated' ? null : 'page 2',
      provenance,
      strength: provenance === 'corroborated' ? 'strong' : 'supporting',
      limit: 'Synthetic limit statement.',
      competencies: [{ jobId: JOB, competencyId, level: 4 }],
    },
  ],
  synthetic: true,
});

// The candidate's email, queued in the send's transaction through the notifications module (AIV-P2-063).
const notifications = createNotifications({
  encryptionKey: randomBytes(32).toString('base64'),
  origin: 'https://credalent.example',
  synthetic: true,
  now: () => NOW,
});
const SARA_EMAIL = 'sara.al.qahtani@example.com';
/** What a person confirmed in the preview (AIV-P1-039). */
const SEND = { message: 'Hi, could you share a dashboard export?', followUp: true };
const emailTo =
  (ctx: WorkspaceContext, to: string) =>
  ({ request, portalToken }: { request: { id: string }; portalToken: string }) =>
    notifications.queueEmail(
      { tx: ctx.tx, workspaceId: ctx.workspaceId },
      {
        template: 'evidence-request',
        to,
        causedBy: request.id,
        sender: { name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo hiring team' },
        data: {
          jobTitle: 'Senior AI Engineer',
          message: SEND.message,
          link: `https://credalent.example${portalPath(portalToken)}`,
          deleteUrl: 'https://credalent.example/l/delete/signed-token',
        },
      },
    );
const queuedFor = async (requestId: string) => {
  const [row] = await withWorkspace(app, w1, (tx) =>
    tx.execute<{ n: number }>(sql`select count(*)::int as n from notifications.message where caused_by = ${requestId}`),
  );
  return row?.n;
};

const outboxTypes = async (workspaceId: string) =>
  (
    await withWorkspace(app, workspaceId, (tx) =>
      tx.execute<{ type: string }>(
        sql`select type from evidence.outbox where type like 'EvidenceRequest%' order by type`,
      ),
    )
  ).map((r) => r.type);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  audit = createAudit(app);
  workspaces = createWorkspaces(app, audit);
  evidence = createEvidence(workspaces, audit, () => NOW);
  const create = async (name: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
      .id;
  w1 = await create('Demo hiring team');
  w2 = await create('Gulf Talent Partners');
  await as(w1, async (ctx) => {
    await evidence.recordEvidence(ctx, record(SARA, 'used by about 9,000 merchants', 'corroborated', LLM));
    await evidence.recordEvidence(ctx, record(SARA, 'cut cost per request by 40%', 'claim', COST));
    await evidence.recordEvidence(ctx, record(SARA, 'built a Gulf Arabic evaluation set', 'awaiting-defence', ARABIC));
    await evidence.recordEvidence(ctx, record(HESSA, 'wrote 148 of 171 test cases', 'corroborated', LLM));
  });
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Migrations', () => {
  it('request tables are owned by aivera_migrator with row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tablename as name, t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'evidence' and t.tablename in ('request', 'request_item', 'portal_token') order by name`);
    expect([...tables]).toEqual(
      ['portal_token', 'request', 'request_item'].map((name) => ({
        name,
        owner: 'aivera_migrator',
        rls: true,
        forced: true,
      })),
    );
  });
});

describe('Scenario: A draft names only open claims, with the default follow-up policy', () => {
  it("Sara's draft has exactly her 2 open claims and follows up after 2 days, at most twice; it is audited", async () => {
    const draft = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: SARA, jobId: JOB }));
    expect(draft.items.map((i) => i.competencyId).toSorted()).toEqual([COST, ARABIC].toSorted());
    expect(draft).toMatchObject({ status: 'draft', followUpAfterDays: 2, followUpMaxCount: 2, sentAt: null });
    expect(await as(w1, (ctx) => evidence.getRequest(ctx, draft.id))).toMatchObject({ status: 'draft' });
    const entries = await audit.listFor(w1, { type: 'evidence_request', id: draft.id });
    expect(entries.map((e) => [e.action, e.after])).toEqual([
      ['evidence_request.created', { candidateId: SARA, jobId: JOB, items: 2 }],
    ]);
    // One open request per candidate per job: the partial unique index refuses a second, mapped to the domain error.
    await expect(as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: SARA, jobId: JOB }))).rejects.toThrow(
      'This candidate already has an open request for this job',
    );
  });
});

describe('Scenario: Nothing to request', () => {
  it('Hessa has no open claims: "Nothing rests on a claim for this job" and no draft is created', async () => {
    await expect(as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: HESSA, jobId: JOB }))).rejects.toThrow(
      'Nothing rests on a claim for this job',
    );
    const [row] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from evidence.request where candidate_id = ${HESSA}`),
    );
    expect(row?.n).toBe(0);
  });
});

describe('Scenario: Only a person can send', () => {
  it('the system recording "sent" is refused and the status stays draft; a person sends, with a hashed token', async () => {
    const [draft] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ id: string }>(sql`select id from evidence.request where candidate_id = ${SARA}`),
    );
    const id = draft?.id ?? '';
    await expect(recordOutcome(w1, id, 'sent' as RequestOutcome)).rejects.toThrow(
      'This request cannot move to that status',
    );
    await expect(recordOutcome(w1, id, 'opened')).rejects.toThrow('This request cannot move to that status');
    expect(await as(w1, (ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'draft', sentAt: null });
    expect(await outboxTypes(w1)).toEqual([]);

    const { request, portalToken } = await as(w1, (ctx) =>
      evidence.sendRequest(ctx, id, SEND, emailTo(ctx, SARA_EMAIL)),
    );
    expect(request).toMatchObject({ status: 'sent', sentAt: NOW });
    expect(await queuedFor(id)).toBe(1);
    const tokens = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ hash: string; expires: string }>(
        sql`select token_hash as hash, to_char(expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as expires from evidence.portal_token where request_id = ${id}`,
      ),
    );
    // Stored hashed: the row holds the SHA-256 of the token, never the token itself.
    expect([...tokens]).toEqual([
      { hash: createHash('sha256').update(portalToken).digest('hex'), expires: '2026-12-20T09:00' },
    ]);
    expect(tokens[0]?.hash).not.toContain(portalToken);
    await expect(as(w1, (ctx) => evidence.sendRequest(ctx, id, SEND, emailTo(ctx, SARA_EMAIL)))).rejects.toThrow(
      'This request cannot move to that status',
    );

    await recordOutcome(w1, id, 'opened');
    await recordOutcome(w1, id, 'answered');
    expect(await outboxTypes(w1)).toEqual([
      'EvidenceRequestAnswered.v1',
      'EvidenceRequestOpened.v1',
      'EvidenceRequestSent.v1',
    ]);
    await as(w1, (ctx) => evidence.closeRequest(ctx, id));
    expect((await audit.listFor(w1, { type: 'evidence_request', id })).map((e) => e.action)).toEqual([
      'evidence_request.created',
      'evidence_request.sent',
      'evidence_request.closed',
    ]);
  });
});

describe('Scenario: A request is "sent" only when an email is queued (AIV-P2-063)', () => {
  // SAFETY: mutation check: caught and ignored a queueEmail failure in sendRequest (status saved apart from the email) -> this test failed
  it('a queuing failure saves nothing, so the request stays a draft ("Not sent"); sending again queues the email with the status', async () => {
    const draft = await as(w1, async (ctx) => {
      await evidence.recordEvidence(ctx, record(OMAR, 'cut onboarding time by 30%', 'claim', COST));
      return evidence.createDraftRequest(ctx, { candidateId: OMAR, jobId: JOB });
    });
    // The address is refused by the notifications module: the email cannot be queued.
    await expect(
      as(w1, (ctx) => evidence.sendRequest(ctx, draft.id, SEND, emailTo(ctx, 'not-an-address'))),
    ).rejects.toThrow();
    expect(await as(w1, (ctx) => evidence.getRequest(ctx, draft.id))).toMatchObject({ status: 'draft', sentAt: null });
    expect(await queuedFor(draft.id)).toBe(0);
    const tokens = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select 1 from evidence.portal_token where request_id = ${draft.id}`),
    );
    expect([...tokens]).toEqual([]);
    expect((await audit.listFor(w1, { type: 'evidence_request', id: draft.id })).map((e) => e.action)).toEqual([
      'evidence_request.created',
    ]);

    // The retry: status, token, event, email and audit entry together.
    await as(w1, (ctx) => evidence.sendRequest(ctx, draft.id, SEND, emailTo(ctx, 'omar.al.suwaidi@example.com')));
    expect(await as(w1, (ctx) => evidence.getRequest(ctx, draft.id))).toMatchObject({ status: 'sent', sentAt: NOW });
    expect(await queuedFor(draft.id)).toBe(1);
  });
});

describe('Feature: Drafted evidence request shown as a preview (AIV-P1-038)', () => {
  // Daniel's two open claims, Cost and reliability (…0e02) before Arabic NLP (…0e03): the order the items are read in.
  const answer = {
    asks: [
      { phrase: 'the onboarding time cut', citations: [{ sourceId: 'S1', quote: 'cut onboarding time by 30%' }] },
      {
        phrase: 'the Arabic intent model you described',
        citations: [{ sourceId: 'S2', quote: 'Arabic intent model' }],
      },
    ],
    examples: ['a dashboard export', 'a short write-up'],
  };
  const sent: Parameters<AiClient['generateStructured']>[0][] = [];
  const drafting = (ai: Pick<AiClient, 'generateStructured'>) =>
    createEvidence(workspaces, audit, () => NOW, undefined, {
      ai: {
        generateStructured: (input) => {
          sent.push(input);
          return ai.generateStructured(input);
        },
      },
      readPerson: async () => ({ displayName: 'Daniel Novak', unnamed: false, emails: [], phones: [] }),
    });
  const model = createAiClient({
    provider: fakeProvider({ completion: JSON.stringify(answer) }),
    budget: memoryTokenBudget(),
  });
  let id: string;

  beforeAll(async () => {
    id = (
      await as(w1, async (ctx) => {
        await evidence.recordEvidence(ctx, record(DANIEL, 'cut onboarding time by 30%', 'claim', COST));
        await evidence.recordEvidence(ctx, record(DANIEL, 'built an Arabic intent model', 'claim', ARABIC));
        return evidence.createDraftRequest(ctx, { candidateId: DANIEL, jobId: JOB });
      })
    ).id;
  });

  it("Scenario: Only her own claims: the model is sent only the request's items, redacted, and each phrase cites its item", async () => {
    const draft = await drafting(model).draftRequestMessage((work) => as(w1, work), id);
    expect(draft.drafted).toEqual({
      phrases: ['the onboarding time cut', 'the Arabic intent model you described'],
      examples: ['a dashboard export', 'a short write-up'],
    });
    expect(sent.at(-1)?.sources.map((s) => s.text)).toEqual([
      'cut onboarding time by 30%',
      'built an Arabic intent model',
    ]);
    expect(sent.at(-1)?.identifiers?.names).toEqual(['Daniel Novak']);
    expect(sent.at(-1)?.prompt).not.toMatch(/Daniel|Novak|onboarding|Arabic/);
    // Drafting is a preview: nothing is saved, queued or sent.
    expect(draft.request).toMatchObject({ status: 'draft', message: null });
    expect(await queuedFor(id)).toBe(0);
  });

  it('Scenario: Model unavailable: the template stands in, still a draft', async () => {
    const down = { generateStructured: async () => Promise.reject(new AiUnavailable('evidence.draftRequest', 'down')) };
    const draft = await drafting(down).draftRequestMessage((work) => as(w1, work), id);
    expect(draft.drafted).toBeNull();
    expect(draft.request.items.map((i) => i.claim)).toEqual([
      'cut onboarding time by 30%',
      'built an Arabic intent model',
    ]);
    // A wrong answer is the same: rejected, never patched (AGENTS.md 3.7).
    const wrong = createAiClient({
      provider: fakeProvider({ completion: JSON.stringify({ ...answer, asks: [answer.asks[1], answer.asks[0]] }) }),
      budget: memoryTokenBudget(),
    });
    expect((await drafting(wrong).draftRequestMessage((work) => as(w1, work), id)).drafted).toBeNull();
  });

  it("A person's edit is saved on the draft and audited without its text; the saved message is not redrafted", async () => {
    const message = 'Hi Daniel, could you share a dashboard export of the onboarding time?';
    await as(w1, (ctx) => evidence.saveRequestMessage(ctx, id, message));
    expect(await as(w1, (ctx) => evidence.getOpenRequest(ctx, DANIEL, JOB))).toMatchObject({ id, message });
    const entries = await audit.listFor(w1, { type: 'evidence_request', id });
    expect(entries.map((e) => [e.action, e.after])).toEqual([
      ['evidence_request.created', { candidateId: DANIEL, jobId: JOB, items: 2 }],
      ['evidence_request.edited', { status: 'draft' }],
    ]);
    const calls = sent.length;
    expect((await drafting(model).draftRequestMessage((work) => as(w1, work), id)).drafted).toBeNull();
    expect(sent).toHaveLength(calls);
    const events = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select 1 from evidence.outbox where payload->>'requestId' = ${id}`),
    );
    expect([...events]).toEqual([]);
    expect(await queuedFor(id)).toBe(0);
  });

  it('a request no longer a draft is neither drafted nor edited', async () => {
    await as(w1, (ctx) => evidence.sendRequest(ctx, id, SEND, emailTo(ctx, 'daniel.novak@example.com')));
    await expect(as(w1, (ctx) => evidence.saveRequestMessage(ctx, id, 'Later.'))).rejects.toThrow(
      'This request cannot move to that status',
    );
    await expect(drafting(model).draftRequestMessage((work) => as(w1, work), id)).rejects.toThrow(
      'This request cannot move to that status',
    );
  });
});

// AIV-P1-169: four drafts waiting on a model that has not answered, over a pool of two connections.
const POOLED = [
  '0190d4a2-0000-7000-8000-00000000c014',
  '0190d4a2-0000-7000-8000-00000000c015',
  '0190d4a2-0000-7000-8000-00000000c016',
  '0190d4a2-0000-7000-8000-00000000c017',
];

/** `promise`, or 'timeout' after `ms`. */
const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), ms))]);

describe('Feature: The model call for a draft runs outside a database transaction (AIV-P1-169)', () => {
  // SAFETY: mutation check: moved the request insert after the audit write in createDraftRequest -> this test failed (the audit saw no request)
  it('Scenario: The draft is saved atomically: when the audit write fails, no request and no item is left', async () => {
    const candidateId = '0190d4a2-0000-7000-8000-00000000c018';
    await as(w1, (ctx) => evidence.recordEvidence(ctx, record(candidateId, 'tuned the ranking model', 'claim', COST)));
    const order: string[] = [];
    const failing = createEvidence(
      workspaces,
      {
        record: async (ctx) => {
          const [row] = await ctx.tx.execute<{ n: number }>(
            sql`select count(*)::int as n from evidence.request where candidate_id = ${candidateId}`,
          );
          order.push(`audit after ${row?.n} request`);
          throw new Error('audit write failed');
        },
      },
      () => NOW,
    );
    await expect(as(w1, (ctx) => failing.createDraftRequest(ctx, { candidateId, jobId: JOB }))).rejects.toThrow(
      'audit write failed',
    );
    // The audit write was last: the request was already written, and rolled back with it.
    expect(order).toEqual(['audit after 1 request']);
    const left = await withWorkspace(app, w1, (tx) =>
      tx.execute<{
        n: number;
      }>(sql`select (select count(*)::int from evidence.request where candidate_id = ${candidateId})
        + (select count(*)::int from evidence.request_item i join evidence.request r on r.id = i.request_id
           where r.candidate_id = ${candidateId}) as n`),
    );
    expect(left[0]?.n).toBe(0);
  });

  // SAFETY: mutation check: ran `ask(sources)` inside the inWorkspace step of draftRequestMessage -> this test failed (2 of 4 asks arrived)
  it('Scenario: Concurrent drafts do not exhaust the pool: no connection is held while the model is pending', async () => {
    const ids = [];
    for (const [i, candidateId] of POOLED.entries()) ids.push(await draftFor(candidateId, `shipped pipeline ${i}`));
    const pool = createDb(urlFor('aivera_app'), { max: 2 });
    const poolAudit = createAudit(pool);
    const poolWorkspaces = createWorkspaces(pool, poolAudit);
    const release = Promise.withResolvers<void>();
    let arrived = 0;
    const allArrived = Promise.withResolvers<void>();
    const blocked = createEvidence(poolWorkspaces, poolAudit, () => NOW, undefined, {
      readPerson: async () => null,
      ai: {
        generateStructured: (async () => {
          if (++arrived === POOLED.length) allArrived.resolve();
          await release.promise;
          return {
            asks: [{ phrase: 'the pipeline you shipped', citations: [] }],
            examples: ['a run log', 'a diagram'],
          };
        }) as AiClient['generateStructured'],
      },
    });
    try {
      const drafts = ids.map((id) =>
        blocked.draftRequestMessage((work) => poolWorkspaces.withWorkspace({ userId: ALEX }, w1, work), id),
      );
      // Every ask reached the model: none is queued behind a connection another holds.
      expect(await within(allArrived.promise, 5000)).not.toBe('timeout');
      // Another member's page still gets a connection at once.
      expect(await within(pool.execute(sql`select 1 as ok`), 2000)).not.toBe('timeout');
      const [idle] = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where usename = 'aivera_app' and state like 'idle in transaction%'`,
      );
      expect(idle?.n).toBe(0);
      release.resolve();
      expect((await Promise.all(drafts)).map((d) => d.drafted?.phrases)).toEqual(
        POOLED.map(() => ['the pipeline you shipped']),
      );
    } finally {
      release.resolve();
      await pool.$client.end();
    }
  });
});

// AIV-P1-039: a draft on one open claim, and what the send stored on the request.
const draftFor = (candidateId: string, claim: string) =>
  as(w1, async (ctx) => {
    await evidence.recordEvidence(ctx, record(candidateId, claim, 'claim', COST));
    return (await evidence.createDraftRequest(ctx, { candidateId, jobId: JOB })).id;
  });
const sentRow = async (id: string) =>
  (
    await withWorkspace(app, w1, (tx) =>
      tx.execute<{ message: string; followUps: number }>(
        sql`select message, follow_up_max_count as "followUps" from evidence.request where id = ${id}`,
      ),
    )
  )[0];

describe('Feature: Send evidence requests after the preview (AIV-P1-039)', () => {
  it('Scenario: Follow-up turned off: the message is stored as sent, no follow-up is scheduled, and it is audited', async () => {
    const id = await draftFor(ARJUN, 'reduced p95 latency by half');
    const message = 'Hi Arjun, could you share the latency dashboard?';
    await as(w1, (ctx) =>
      evidence.sendRequest(ctx, id, { message, followUp: false }, emailTo(ctx, 'arjun@example.com')),
    );
    expect(await sentRow(id)).toEqual({ message, followUps: 0 });
    const [sent] = (await audit.listFor(w1, { type: 'evidence_request', id })).filter(
      (e) => e.action === 'evidence_request.sent',
    );
    // Actor and change, never the message (AGENTS.md 1.2, 3.6).
    expect(sent).toMatchObject({
      actor: { type: 'user', id: ALEX },
      before: { status: 'draft' },
      after: { status: 'sent', followUpMaxCount: 0 },
    });
    expect(JSON.stringify(sent)).not.toContain('latency');
    expect(await queuedFor(id)).toBe(1);
  });

  // SAFETY: mutation check: dropped eq(request.status, from) from requestStore.setStatus (no compare-and-set) -> this test failed (2 emails)
  it('Scenario: Double click sends once: two sends racing for one draft queue exactly one email and one token', async () => {
    const id = await draftFor(LAYLA, 'shipped an Arabic OCR pipeline');
    // Two connections, so the second send really runs while the first holds the row (the suite's pool has one).
    const db2 = createDb(urlFor('aivera_app'), { max: 2 });
    const racing = createEvidence(createWorkspaces(db2, createAudit(db2)), createAudit(db2), () => NOW);
    const send = (queue: (ctx: WorkspaceContext) => Parameters<EvidenceContract['sendRequest']>[3]) =>
      createWorkspaces(db2, createAudit(db2)).withWorkspace({ userId: ALEX }, w1, (ctx) =>
        racing.sendRequest(ctx, id, SEND, queue(ctx)),
      );
    const holding = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      // The first has moved the row to "sent" and waits, uncommitted; the second reads "draft" and blocks on the row.
      const first = send((ctx) => async (sent) => {
        holding.resolve();
        await release.promise;
        return emailTo(ctx, 'layla@example.com')(sent);
      });
      await holding.promise;
      const second = send((ctx) => emailTo(ctx, 'layla@example.com'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      release.resolve();
      const results = await Promise.allSettled([first, second]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      const [, refused] = results;
      expect(refused?.status === 'rejected' && refused.reason).toBeInstanceOf(EvidenceError);
    } finally {
      await db2.$client.end();
    }
    expect(await queuedFor(id)).toBe(1);
    const tokens = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`select 1 from evidence.portal_token where request_id = ${id}`),
    );
    expect(tokens).toHaveLength(1);
    expect((await audit.listFor(w1, { type: 'evidence_request', id })).map((e) => e.action)).toEqual([
      'evidence_request.created',
      'evidence_request.sent',
    ]);
  });

  it('Scenario: Send in bulk: one transaction, each request its own token and email, every audit entry written', async () => {
    const ids = [
      await draftFor(PRIYA, 'led the search relevance rewrite'),
      await draftFor(YOUSSEF, 'built a route optimiser'),
    ];
    const sent = await as(w1, (ctx) =>
      evidence.sendRequests(
        ctx,
        ids.map((requestId, i) => ({
          requestId,
          message: `Hi, request ${i + 1}: could you share a dashboard export?`,
          followUp: true,
          channel: 'email' as const,
          queueEmail: emailTo(ctx, `candidate${i + 1}@example.com`),
        })),
      ),
    );
    expect(new Set(sent.map((s) => s.portalToken)).size).toBe(2);
    const hashes = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ hash: string }>(
        sql`select token_hash as hash from evidence.portal_token where request_id in (${ids[0]}, ${ids[1]})`,
      ),
    );
    expect(new Set(hashes.map((h) => h.hash)).size).toBe(2);
    for (const id of ids) {
      expect(await queuedFor(id)).toBe(1);
      expect((await audit.listFor(w1, { type: 'evidence_request', id })).map((e) => e.action)).toContain(
        'evidence_request.sent',
      );
    }
  });

  // The Evidence page's "Send 3 requests" calls sendEvidenceRequests, which calls this one sendRequests (no second path).
  // SAFETY: mutation check: sendAll kept the draft's default policy (found.followUpMaxCount, no after-days) -> this test failed
  it("Scenario: Preview, then send on the Evidence page (AIV-P1-107): three sent with the workspace's policy, each audited", async () => {
    const ids: string[] = [];
    for (const [i, candidateId] of EVIDENCE_PAGE.entries())
      ids.push(await draftFor(candidateId, `shipped project ${i + 1}`));
    // The workspace follows up after 3 days, at most once: what the preview stated is what the send stores.
    await as(w1, (ctx) => workspaces.updateSettings(ctx, { evidenceFollowUpAfterDays: 3, evidenceFollowUpMax: 1 }));
    try {
      for (const id of ids) expect(await queuedFor(id)).toBe(0);
      await as(w1, (ctx) =>
        evidence.sendRequests(
          ctx,
          ids.map((requestId, i) => ({
            requestId,
            message: `Hi, request ${i + 1}: could you share a dashboard export?`,
            followUp: true,
            channel: 'email' as const,
            queueEmail: emailTo(ctx, `applicant${i + 1}@example.com`),
          })),
        ),
      );
    } finally {
      await as(w1, (ctx) => workspaces.updateSettings(ctx, { evidenceFollowUpAfterDays: 2, evidenceFollowUpMax: 2 }));
    }
    for (const id of ids) {
      expect(await queuedFor(id)).toBe(1);
      const [row] = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ status: string; afterDays: number; maxCount: number }>(
          sql`select status, follow_up_after_days as "afterDays", follow_up_max_count as "maxCount"
              from evidence.request where id = ${id}`,
        ),
      );
      expect(row).toEqual({ status: 'sent', afterDays: 3, maxCount: 1 });
      const sent = (await audit.listFor(w1, { type: 'evidence_request', id })).filter(
        (e) => e.action === 'evidence_request.sent',
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        actor: { type: 'user', id: ALEX },
        after: { status: 'sent', followUpAfterDays: 3, followUpMaxCount: 1, channel: 'email' },
      });
      expect(sent[0]?.occurredAt).toBeInstanceOf(Date);
    }
  });

  // SAFETY: mutation check: caught and skipped a failing send inside sendAll's loop (per-request catch) -> this test failed
  it('a bulk send is all or none: when the second email cannot be queued, the first request is not sent either', async () => {
    const [first, second] = [
      await draftFor(MARIA, 'built retrieval pipelines'),
      await draftFor(PAOLO, 'led the event sourcing move'),
    ];
    await expect(
      as(w1, (ctx) =>
        evidence.sendRequests(ctx, [
          { requestId: first, ...SEND, channel: 'email', queueEmail: emailTo(ctx, 'maria@example.com') },
          // Refused by the notifications module: the email cannot be queued.
          { requestId: second, ...SEND, channel: 'email', queueEmail: emailTo(ctx, 'not-an-address') },
        ]),
      ),
    ).rejects.toThrow();
    for (const id of [first, second]) {
      expect(await as(w1, (ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'draft', sentAt: null });
      expect(await queuedFor(id)).toBe(0);
      const tokens = await withWorkspace(app, w1, (tx) =>
        tx.execute(sql`select 1 from evidence.portal_token where request_id = ${id}`),
      );
      expect(tokens).toHaveLength(0);
      expect((await audit.listFor(w1, { type: 'evidence_request', id })).map((e) => e.action)).toEqual([
        'evidence_request.created',
      ]);
    }
  });

  it('Scenario: Not allowed: an interviewer sending is refused and nothing is queued', async () => {
    const id = await draftFor(HUDA, 'ran the vendor evaluation');
    await admin.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LINA}, 'interviewer', 'active')`,
    );
    await expect(
      workspaces.withWorkspace({ userId: LINA }, w1, (ctx) =>
        evidence.sendRequest(ctx, id, SEND, emailTo(ctx, 'huda@example.com')),
      ),
    ).rejects.toThrow('Forbidden');
    expect(await as(w1, (ctx) => evidence.getRequest(ctx, id))).toMatchObject({ status: 'draft' });
    expect(await queuedFor(id)).toBe(0);
  });

  // AIV-P1-235: request_evidence's confirm is this send, with the assistant it came through on the entry.
  // SAFETY: mutation check: sendAll dropped `send.connector` from the entry -> this test failed (no via)
  it('From the assistant: one email, and the send audited via the connector as the last statement', async () => {
    const tarek = '0190d4a2-0000-7000-9000-0000000025ce'; // Tarek Mansour
    const id = await draftFor(tarek, 'designed the evaluation harness');
    await as(w1, (ctx) =>
      evidence.sendRequests(ctx, [
        {
          requestId: id,
          ...SEND,
          channel: 'email',
          queueEmail: emailTo(ctx, 'tarek.mansour@example.com'),
          connector: { client: 'Claude', tool: 'request_evidence' },
        },
      ]),
    );
    expect(await queuedFor(id)).toBe(1);
    const entries = await audit.listFor(w1, { type: 'evidence_request', id });
    expect(entries.at(-1)).toMatchObject({
      action: 'evidence_request.sent',
      actor: { type: 'user', id: ALEX },
      after: { status: 'sent', channel: 'email', via: 'connector', client: 'Claude', tool: 'request_evidence' },
    });
    expect(JSON.stringify(entries)).not.toContain('tarek.mansour@example.com');
  });
});

// AIV-P1-204: a request sent by a copied link, as stored.
const sha = (token: string) => createHash('sha256').update(token).digest('hex');
const linkRow = async (id: string) =>
  (
    await withWorkspace(app, w1, (tx) =>
      tx.execute<{ status: string; channel: string; followUps: number; hash: string }>(
        sql`select r.status, r.sent_channel as channel, r.follow_up_max_count as "followUps", t.token_hash as hash
            from evidence.request r join evidence.portal_token t on t.request_id = r.id where r.id = ${id}`,
      ),
    )
  )[0];
const sendByLink = (id: string) =>
  as(w1, (ctx) =>
    evidence.sendRequests(ctx, [{ requestId: id, message: SEND.message, followUp: true, channel: 'link' }]),
  );

describe('Feature: Send an evidence request yourself when email is off (AIV-P1-204)', () => {
  // SAFETY: mutation check: `channel === 'email' &&` removed from sendAll's follow-up count -> this test failed (request_sent_channel_check)
  it('Scenario: Confirming creates the request: sent by link, hashed token, no follow-up, no email, audited last', async () => {
    const id = await draftFor(NADIA, 'led the payments reconciliation rebuild');
    const [sent] = await sendByLink(id);
    expect(await linkRow(id)).toEqual({
      status: 'sent',
      channel: 'link',
      followUps: 0,
      hash: sha(sent?.portalToken ?? ''),
    });
    expect(await queuedFor(id)).toBe(0);
    // A second press (a double click, a retry) creates no second link.
    await expect(sendByLink(id)).rejects.toMatchObject({ code: 'request_status' });
    expect((await linkRow(id))?.hash).toBe(sha(sent?.portalToken ?? ''));
    const entries = await audit.listFor(w1, { type: 'evidence_request', id });
    expect(entries.at(-1)).toMatchObject({
      action: 'evidence_request.sent',
      actor: { type: 'user', id: ALEX },
      after: { status: 'sent', followUpMaxCount: 0, channel: 'link' },
    });
    expect(JSON.stringify(entries)).not.toContain(sent?.portalToken);
  });

  it('Scenario: A lost link is replaced: the old hash is gone, the new one stored, audited; an emailed request is refused', async () => {
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, NADIA, JOB)))?.id ?? '';
    const before = (await linkRow(id))?.hash;
    const issued = await as(w1, (ctx) => evidence.reissuePortalLink(ctx, id));
    expect((await linkRow(id))?.hash).toBe(sha(issued.portalToken));
    expect((await linkRow(id))?.hash).not.toBe(before);
    expect((await audit.listFor(w1, { type: 'evidence_request', id })).at(-1)).toMatchObject({
      action: 'evidence_request.link_reissued',
      actor: { type: 'user', id: ALEX },
    });
    // An emailed request (Arjun's, above) keeps its link: follow-ups and the email name it.
    const emailed = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, ARJUN, JOB)))?.id ?? '';
    await expect(as(w1, (ctx) => evidence.reissuePortalLink(ctx, emailed))).rejects.toMatchObject({
      code: 'request_status',
    });
  });

  // SAFETY: mutation check: dropped eq(portalToken.tokenHash, fromHash) from requestStore.replaceToken -> this test failed (2 links)
  it('a double click on "Make a new link" issues one link: the second reissue finds the token changed', async () => {
    const id = await draftFor(KARIM, 'moved the fraud model to streaming');
    await sendByLink(id);
    const db2 = createDb(urlFor('aivera_app'), { max: 2 });
    const reissue = () =>
      createWorkspaces(db2, createAudit(db2)).withWorkspace({ userId: ALEX }, w1, (ctx) =>
        createEvidence(createWorkspaces(db2, createAudit(db2)), createAudit(db2), () => NOW).reissuePortalLink(ctx, id),
      );
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      // A third transaction holds the token row, so both reissues read the same hash and then queue on its update.
      const holder = admin.transaction(async (tx) => {
        await tx.execute(sql`select 1 from evidence.portal_token where request_id = ${id} for update`);
        locked.resolve();
        await release.promise;
      });
      await locked.promise;
      const both = Promise.allSettled([reissue(), reissue()]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      release.resolve();
      await holder;
      expect((await both).map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    } finally {
      await db2.$client.end();
    }
    expect(
      (await audit.listFor(w1, { type: 'evidence_request', id })).filter(
        (e) => e.action === 'evidence_request.link_reissued',
      ),
    ).toHaveLength(1);
  });

  it('Scenario: Another workspace cannot reach the request: refused as not found, and an interviewer is forbidden', async () => {
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, KARIM, JOB)))?.id ?? '';
    await expect(as(w2, (ctx) => evidence.reissuePortalLink(ctx, id))).rejects.toMatchObject({
      code: 'request_not_found',
    });
    await expect(
      workspaces.withWorkspace({ userId: LINA }, w1, (ctx) => evidence.reissuePortalLink(ctx, id)),
    ).rejects.toThrow('Forbidden');
  });
});

// AIV-P1-170: what the worker's evidence queue does with EmailNotDelivered.v1, as the consumer runs it.
type NotDeliveredEvent = {
  messageId: string;
  causedBy: string;
  template: 'evidence-request' | 'member-invitation';
  status: 'failed' | 'bounced';
};
const consumeNotDelivered = async (workspaceId: string, payload: NotDeliveredEvent, id = uuidv7()) => {
  const consumer = createConsumer({
    db: app,
    queue: EVIDENCE_QUEUE,
    handlers: [createNotDeliveredHandler({ event: EmailNotDeliveredV1, now: () => NOW }) as Handler<unknown>],
    now: () => NOW,
  });
  const settled: string[] = [];
  const message: Delivery = {
    body: {
      id,
      type: EmailNotDeliveredV1.type,
      workspaceId,
      occurredAt: NOW.toISOString(),
      payload,
      correlationId: null,
    },
    deliveryCount: 1,
    complete: async () => void settled.push('complete'),
    abandon: async () => void settled.push('abandon'),
    deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
  };
  await consumer.handle(message);
  return settled;
};
const delivery = async (id: string) =>
  (
    await withWorkspace(app, w1, (tx) =>
      tx.execute<{ status: string; failure: string | null; messageId: string | null }>(
        sql`select status, delivery_failure as failure, email_message_id as "messageId" from evidence.request where id = ${id}`,
      ),
    )
  )[0];
/** A request sent to `candidateId` by email, and its email's message id. */
const sentByEmail = async (candidateId: string, claim: string) => {
  const id = await draftFor(candidateId, claim);
  await as(w1, (ctx) => evidence.sendRequest(ctx, id, SEND, emailTo(ctx, 'applicant@example.com')));
  return { id, messageId: (await delivery(id))?.messageId ?? '' };
};

describe('Feature: An evidence request whose email is not delivered (AIV-P1-170)', () => {
  it('Scenario: A bounced email marks the request "Not delivered", its status stays "sent", recorded once', async () => {
    const { id, messageId } = await sentByEmail(SAMIR, 'cut the cloud bill by a third');
    expect(messageId).toMatch(/^[0-9a-f-]{36}$/);
    const event = { messageId, causedBy: id, template: 'evidence-request' as const, status: 'bounced' as const };
    const eventId = uuidv7();
    expect(await consumeNotDelivered(w1, event, eventId)).toEqual(['complete']);
    // The same event redelivered, and a second report's event for the same email, change nothing more.
    expect(await consumeNotDelivered(w1, event, eventId)).toEqual(['complete']);
    expect(await consumeNotDelivered(w1, { ...event, status: 'failed' })).toEqual(['complete']);
    expect(await delivery(id)).toEqual({ status: 'sent', failure: 'bounced', messageId });
    expect(await as(w1, (ctx) => evidence.getOpenRequest(ctx, SAMIR, JOB))).toMatchObject({
      status: 'sent',
      deliveryFailure: 'bounced',
      deliveryFailedAt: NOW,
    });
    expect(await as(w1, (ctx) => evidence.listUndeliveredRequests(ctx))).toEqual([
      { requestId: id, candidateId: SAMIR, jobId: JOB, failure: 'bounced', failedAt: NOW, message: SEND.message },
    ]);
  });

  it('an older email of the request, or another template, is ignored', async () => {
    const { id, messageId } = await sentByEmail(RANA, 'ran the data platform migration');
    await consumeNotDelivered(w1, {
      messageId: uuidv7(),
      causedBy: id,
      template: 'evidence-request',
      status: 'failed',
    });
    await consumeNotDelivered(w1, { messageId, causedBy: id, template: 'member-invitation', status: 'failed' });
    expect(await delivery(id)).toMatchObject({ failure: null });
    await consumeNotDelivered(w1, { messageId, causedBy: id, template: 'evidence-request', status: 'failed' });
    expect(await delivery(id)).toMatchObject({ status: 'sent', failure: 'failed' });
  });

  it('Scenario: Sending again queues one email with a new link, clears "Not delivered" and audits it last', async () => {
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, SAMIR, JOB)))?.id ?? '';
    const before = await delivery(id);
    const tokenBefore = (await linkRow(id))?.hash;
    const sent = await as(w1, (ctx) => evidence.resendRequest(ctx, id, emailTo(ctx, 'applicant@example.com')));
    expect(await queuedFor(id)).toBe(2);
    const after = await delivery(id);
    expect(after).toMatchObject({ status: 'sent', failure: null });
    expect(after?.messageId).not.toBe(before?.messageId);
    expect((await linkRow(id))?.hash).toBe(sha(sent.portalToken));
    expect((await linkRow(id))?.hash).not.toBe(tokenBefore);
    expect((await audit.listFor(w1, { type: 'evidence_request', id })).at(-1)).toMatchObject({
      action: 'evidence_request.resent',
      actor: { type: 'user', id: ALEX },
      before: { status: 'not_delivered', failure: 'bounced' },
      after: { status: 'sent' },
    });
    expect((await as(w1, (ctx) => evidence.listUndeliveredRequests(ctx))).map((r) => r.requestId)).not.toContain(id);
    // The first email's late report is stale now: it records nothing.
    await consumeNotDelivered(w1, {
      messageId: before?.messageId ?? '',
      causedBy: id,
      template: 'evidence-request',
      status: 'bounced',
    });
    expect(await delivery(id)).toMatchObject({ failure: null });
    // A delivered request is not sent again.
    await expect(
      as(w1, (ctx) => evidence.resendRequest(ctx, id, emailTo(ctx, 'applicant@example.com'))),
    ).rejects.toMatchObject({ code: 'request_status' });
    expect(await queuedFor(id)).toBe(2);
  });

  // SAFETY: mutation check: dropped isNotNull(request.deliveryFailedAt) from requestStore.clearNotDelivered -> this test failed (3 emails)
  it('Scenario: A double click sends once: two resends racing on two connections queue one email', async () => {
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, RANA, JOB)))?.id ?? '';
    const db2 = createDb(urlFor('aivera_app'), { max: 2 });
    const resend = () =>
      createWorkspaces(db2, createAudit(db2)).withWorkspace({ userId: ALEX }, w1, (ctx) =>
        createEvidence(createWorkspaces(db2, createAudit(db2)), createAudit(db2), () => NOW).resendRequest(
          ctx,
          id,
          emailTo(ctx, 'applicant@example.com'),
        ),
      );
    const locked = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      // A third transaction holds the request row, so both resends read the failure and then queue on its update.
      const holder = admin.transaction(async (tx) => {
        await tx.execute(sql`select 1 from evidence.request where id = ${id} for update`);
        locked.resolve();
        await release.promise;
      });
      await locked.promise;
      const both = Promise.allSettled([resend(), resend()]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      release.resolve();
      await holder;
      expect((await both).map((r) => r.status).toSorted()).toEqual(['fulfilled', 'rejected']);
    } finally {
      await db2.$client.end();
    }
    expect(await queuedFor(id)).toBe(2);
  });

  // SAFETY: mutation check: removed the authorize call from resendRequest -> this test failed (an interviewer resent it)
  it('Scenario Outline: An interviewer or a hiring owner neither lists nor resends it, and nothing is queued', async () => {
    const { id, messageId } = await sentByEmail(ZAID, 'built the payments ledger');
    await consumeNotDelivered(w1, { messageId, causedBy: id, template: 'evidence-request', status: 'bounced' });
    await admin.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status)
        values (${w1}, ${LINA}, 'interviewer', 'active'), (${w1}, ${HANA}, 'hiring_owner', 'active')
        on conflict do nothing`,
    );
    for (const userId of [LINA, HANA]) {
      await expect(
        workspaces.withWorkspace({ userId }, w1, (ctx) => evidence.listUndeliveredRequests(ctx)),
      ).rejects.toThrow('Forbidden');
      await expect(
        workspaces.withWorkspace({ userId }, w1, (ctx) =>
          evidence.resendRequest(ctx, id, emailTo(ctx, 'applicant@example.com')),
        ),
      ).rejects.toThrow('Forbidden');
    }
    expect(await queuedFor(id)).toBe(1);
    expect(await delivery(id)).toMatchObject({ failure: 'bounced' });
  });

  // SAFETY: mutation check: ALTER POLICY request_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (W2 saw W1's undelivered request)
  it("Scenario: Another workspace's failure never reaches mine, even with the repository filter removed", async () => {
    expect(await as(w2, (ctx) => evidence.listUndeliveredRequests(ctx))).toEqual([]);
    expect([
      ...(await withWorkspace(app, w2, (tx) =>
        tx.execute(sql`select id from evidence.request where delivery_failed_at is not null`),
      )),
    ]).toEqual([]);
    // An event naming W1's request in W2's workspace records nothing.
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, RANA, JOB)))?.id ?? '';
    const before = await delivery(id);
    await consumeNotDelivered(w2, {
      messageId: before?.messageId ?? '',
      causedBy: id,
      template: 'evidence-request',
      status: 'failed',
    });
    expect(await delivery(id)).toEqual(before);
  });
});

describe('Invariants the database enforces', () => {
  it('a link request with automatic follow-ups is refused (AIV-P1-204)', async () => {
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`update evidence.request set follow_up_max_count = 2 where sent_channel = 'link'`),
      ),
    ).rejects.toThrow('request_sent_channel_check');
  });

  it('a draft with a sent time, or a sent request without one, is refused', async () => {
    const [row] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ id: string; status: string }>(sql`select id, status from evidence.request limit 1`),
    );
    expect(row?.id).toBeDefined();
    for (const change of [sql`status = 'draft', sent_at = now()`, sql`status = 'sent', sent_at = null`])
      await expect(
        withWorkspace(app, w1, (tx) =>
          tx.execute(sql`update evidence.request set ${change} where id = ${row?.id ?? ''}`),
        ),
      ).rejects.toThrow('request_sent_check');
  });
});

describe('Scenario: Requests are workspace-scoped', () => {
  // SAFETY: mutation check: ALTER POLICY request_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (W2 saw W1's request)
  it('a request in W1 is not visible from W2, even with no WHERE clause', async () => {
    const [own] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ id: string }>(sql`select id from evidence.request limit 1`),
    );
    expect(own?.id).toBeDefined();
    expect(await as(w2, (ctx) => evidence.getRequest(ctx, own?.id ?? ''))).toBeNull();
    for (const table of ['request', 'request_item', 'portal_token'])
      expect([
        ...(await withWorkspace(app, w2, (tx) =>
          tx.execute(sql`select * from ${sql.identifier('evidence')}.${sql.identifier(table)}`),
        )),
      ]).toEqual([]);
  });
});

describe('Scenario: The seed reset still purges a workspace holding requests', () => {
  // SAFETY: mutation check: removed the request delete from deleteSynthetic -> this test failed (foreign key on request_item)
  it('purgeSyntheticEvidence deletes requests, their items and tokens with the evidence', async () => {
    await as(w1, (ctx) => evidence.purgeSyntheticEvidence(ctx));
    for (const table of ['request', 'request_item', 'portal_token', 'item'])
      expect([
        ...(await withWorkspace(app, w1, (tx) =>
          tx.execute(sql`select * from ${sql.identifier('evidence')}.${sql.identifier(table)}`),
        )),
      ]).toEqual([]);
  });
});
