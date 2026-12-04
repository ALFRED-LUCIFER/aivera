import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db, type Envelope } from '@credalent/db';
import type { EvidenceContract, EvidencePortal, PortalAnswer, RecordEvidenceInput } from '@credalent/evidence';
import { createEvidence, createEvidencePortal, createRequestAnsweredHandler } from '@credalent/evidence/composition';
import { createNotifications } from '@credalent/notifications/composition';
import { log } from '@credalent/observability';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces, workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql, type SQL } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// AIV-P1-210: a GitHub profile a CV lists that Credalent could not read (an `evidence.profile_expansion` settled
// `not_expandable`) is its own evidence request item, `evidence.request_profile_item`, with its own upload-page slot.
// Against real PostgreSQL as the non-owner aivera_app role (aivera_public for the link lookup). Synthetic cast only
// (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const migrations = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'modules',
  'evidence',
  'src',
  'infrastructure',
  'migrations',
);

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of the demo workspace
const CAMILLE = '0190d4a2-0000-7000-8000-0000000052ca'; // a hiring owner
const MARIA = '0190d4a2-0000-7000-8000-00000000d00a'; // the listed profile is her only gap
const MARIA_TWO = '0190d4a2-0000-7000-8000-00000000d00b'; // two claims and the listed profile
const MARIA_LEFT = '0190d4a2-0000-7000-8000-00000000d00c'; // the same, and the recruiter leaves the profile out
const NOW = new Date('2026-11-20T09:00:00.000Z');
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const COST = '0190d4a2-0000-7000-8000-0000000c0e02';
const ARABIC = '0190d4a2-0000-7000-8000-0000000c0e03';
const LOGIN = 'maria-santos-credalent-example';
const REPOSITORY = 'https://github.com/maria-santos-credalent-example/rag-eval-harness';

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;
let evidence: EvidenceContract;
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>, userId = ALEX) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const rows = async <T extends Record<string, unknown>>(workspaceId: string, query: SQL) => [
  ...(await withWorkspace(app, workspaceId, (tx) => tx.execute<T>(query))),
];

const claim = (candidateId: string, excerpt: string, competencyId: string): RecordEvidenceInput => ({
  candidateId,
  source: { kind: 'cv', label: 'CV', url: null, blobFileId: null, capturedAt: NOW, checkedAt: null, checkMethod: null },
  items: [
    {
      excerpt,
      excerptSpan: 'page 2',
      provenance: 'claim',
      strength: 'supporting',
      limit: 'Synthetic limit statement.',
      competencies: [{ jobId: JOB, competencyId, level: 4 }],
    },
  ],
  synthetic: true,
});

/** The CV's GitHub profile as the worker's expansion settled it: not readable (AIV-P1-112, AIV-P1-179). */
const listedProfile = (workspaceId: string, candidateId: string) =>
  rows(
    workspaceId,
    sql`insert into evidence.profile_expansion (workspace_id, id, candidate_id, login, synthetic, status, queued)
      values (${workspaceId}, gen_random_uuid(), ${candidateId}, ${LOGIN}, true, 'not_expandable', 0)`,
  );

const portal = (): EvidencePortal =>
  createEvidencePortal({
    db: app,
    readPerson: async () => ({ displayName: 'Maria Santos', unnamed: false, emails: [], phones: [] }),
    readJobTitle: async () => 'Senior AI Engineer',
    readCompetencies: async () => [
      { id: ARABIC, name: 'Arabic language evaluation' },
      { id: COST, name: 'Cost and reliability' },
    ],
    cleanPortalFile: async () => false,
    workspaceActive: workspaceActiveAsSystem,
    deletePortalFiles: async () => 0,
    audit: createAudit(app),
    now: () => NOW,
  });

const sendLink = (workspaceId: string, requestId: string, withoutListedProfile = false) =>
  as(workspaceId, async (ctx) => {
    const [sent] = await evidence.sendRequests(ctx, [
      { requestId, message: 'Hi Maria, a link please.', followUp: false, withoutListedProfile, channel: 'link' },
    ]);
    return sent?.portalToken ?? '';
  });

const answer = (competencyId: string, over: Partial<PortalAnswer> = {}): PortalAnswer => ({
  competencyId,
  link: null,
  fileId: null,
  interview: false,
  ...over,
});

const profileRow = (workspaceId: string, requestId: string) =>
  rows<{ expansion_id: string; link: string | null; interview: boolean }>(
    workspaceId,
    sql`select expansion_id, link, interview from evidence.request_profile_item where request_id = ${requestId}`,
  );

const logSpies = () => [vi.spyOn(log, 'info'), vi.spyOn(log, 'warn'), vi.spyOn(log, 'error'), vi.spyOn(log, 'debug')];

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
    for (const candidateId of [MARIA_TWO, MARIA_LEFT]) {
      await evidence.recordEvidence(ctx, claim(candidateId, 'cut cost per request by 40%', COST));
      await evidence.recordEvidence(ctx, claim(candidateId, 'built a Gulf Arabic evaluation set', ARABIC));
    }
  });
  for (const candidateId of [MARIA, MARIA_TWO, MARIA_LEFT]) await listedProfile(w1, candidateId);
  await listedProfile(w2, MARIA);
  await admin.execute(
    sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${CAMILLE}, 'hiring_owner', 'active')`,
  );
});

afterAll(async () => {
  vi.restoreAllMocks();
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Migrations', () => {
  it('request_profile_item is owned by aivera_migrator with row-level security enabled and forced', async () => {
    const [table] = await admin.execute<{ owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'evidence' and t.tablename = 'request_profile_item'`);
    expect(table).toEqual({ owner: 'aivera_migrator', rls: true, forced: true });
  });

  it('applies forward on a database holding requests and answers, which it leaves untouched', async () => {
    const db = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
    const before = mkdtempSync(join(tmpdir(), 'evidence-0042-'));
    const owner = createDb(db.getConnectionUri(), { max: 1 });
    const migrator = createDb(
      `postgres://aivera_migrator:local_dev_only@${db.getHost()}:${db.getPort()}/${db.getDatabase()}`,
      { max: 1 },
    );
    try {
      await owner.$client.unsafe(rolesSql);
      // The evidence migrations as they were before this ticket: 0000 to 0042.
      cpSync(migrations, before, { recursive: true });
      const journal = JSON.parse(readFileSync(join(before, 'meta', '_journal.json'), 'utf8')) as {
        entries: { idx: number }[];
      };
      journal.entries = journal.entries.filter((e) => e.idx <= 42);
      writeFileSync(join(before, 'meta', '_journal.json'), JSON.stringify(journal));
      const run = (folder: string) =>
        migrate(migrator, { migrationsFolder: folder, migrationsSchema: 'migrations', migrationsTable: 'evidence' });
      await run(before);
      const W = '0190d4a2-0000-7000-8000-00000000aa01';
      const scoped = (query: SQL) =>
        migrator.transaction(async (tx) => {
          await tx.execute(sql`select set_config('app.workspace_id', ${W}, true)`);
          return [...(await tx.execute(query))];
        });
      await scoped(sql`with s as (insert into evidence.source (id, workspace_id, candidate_id, kind, label, captured_at,
          synthetic, created_at) values ('0190d4a2-0000-7000-8000-00000000ab01', ${W}, ${MARIA}, 'cv', 'CV', now(), true,
          now()) returning id),
        i as (insert into evidence.item (id, workspace_id, source_id, candidate_id, excerpt, provenance, strength,
          limit_statement, synthetic, created_at) select '0190d4a2-0000-7000-8000-00000000ab02', ${W}, id, ${MARIA},
          'cut cost', 'claim', 'supporting', 'A claim.', true, now() from s returning id),
        r as (insert into evidence.request (id, workspace_id, candidate_id, job_id, requested_by, status, sent_at,
          follow_up_max_count, created_at) values ('0190d4a2-0000-7000-8000-00000000ab03', ${W}, ${MARIA}, ${JOB},
          ${ALEX}, 'sent', now(), 0, now()) returning id),
        ri as (insert into evidence.request_item (workspace_id, request_id, competency_id, item_id, claim)
          select ${W}, r.id, ${COST}, i.id, 'cut cost' from r, i returning request_id)
        insert into evidence.request_answer (workspace_id, request_id, competency_id, link, interview, updated_at)
          select ${W}, request_id, ${COST}, 'https://work.credalent.example/cost', false, now() from ri`);
      const stored = () =>
        scoped(sql`select r.status, ri.claim, a.link from evidence.request r
          join evidence.request_item ri on ri.request_id = r.id join evidence.request_answer a on a.request_id = r.id`);
      const kept = await stored();
      await run(migrations);
      expect(await stored()).toEqual(kept);
      expect(kept).toHaveLength(1);
      expect(await scoped(sql`select * from evidence.request_profile_item`)).toEqual([]);
    } finally {
      await migrator.$client.end();
      await owner.$client.end();
      rmSync(before, { recursive: true, force: true });
      await db.stop();
    }
  });
});

describe('Feature: Ask for a public repository when the GitHub profile on a CV cannot be read', () => {
  let onlyId = '';
  let onlyToken = '';
  const spies: ReturnType<typeof logSpies> = [];

  it('Scenario: The listed profile alone can be requested, after a preview', async () => {
    spies.push(...logSpies());
    const draft = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: MARIA, jobId: JOB }));
    onlyId = draft.id;
    expect(draft).toMatchObject({ status: 'draft', items: [], listedProfile: { login: LOGIN } });
    // Nothing is sent until a person sends it.
    expect(await rows(w1, sql`select 1 from evidence.portal_token where request_id = ${onlyId}`)).toEqual([]);
    // The template asks for the repository: no claim for the model to phrase.
    expect((await evidence.draftRequestMessage((work) => as(w1, work), onlyId)).drafted).toBeNull();
    onlyToken = await sendLink(w1, onlyId);
    expect((await as(w1, (ctx) => evidence.getRequest(ctx, onlyId)))?.status).toBe('sent');
    // Stored as a listed-profile item: the table has no competency, and no claim item was written.
    const [stored] = await profileRow(w1, onlyId);
    expect(stored).toMatchObject({ link: null, interview: false });
    expect(await rows(w1, sql`select 1 from evidence.request_item where request_id = ${onlyId}`)).toEqual([]);
    const entries = await audit.listFor(w1, { type: 'evidence_request', id: onlyId });
    expect(entries.map((e) => [e.action, 'id' in e.actor ? e.actor.id : null])).toEqual([
      ['evidence_request.created', ALEX],
      ['evidence_request.sent', ALEX],
    ]);
    expect(entries[0]?.after).toEqual({ candidateId: MARIA, jobId: JOB, items: 0, listedProfile: true });
    expect(entries[1]?.after).toMatchObject({ status: 'sent', listedProfile: true });
  });

  it('Scenario: The listed profile sits next to claim items, and I can leave it out', async () => {
    const kept = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: MARIA_TWO, jobId: JOB }));
    expect(kept.items).toHaveLength(2);
    expect(kept.listedProfile?.login).toBe(LOGIN);
    const left = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: MARIA_LEFT, jobId: JOB }));
    await sendLink(w1, left.id, true);
    expect((await as(w1, (ctx) => evidence.getRequest(ctx, left.id)))?.listedProfile).toBeNull();
    expect(await profileRow(w1, left.id)).toEqual([]);
    expect(await rows(w1, sql`select 1 from evidence.request_item where request_id = ${left.id}`)).toHaveLength(2);
    // The audit says the item was left out.
    const [, sent] = await audit.listFor(w1, { type: 'evidence_request', id: left.id });
    expect(sent?.after).toMatchObject({ status: 'sent', listedProfile: false });
  });

  it('Scenario: The candidate gives a repository link in its own slot', async () => {
    const id = (await as(w1, (ctx) => evidence.getOpenRequest(ctx, MARIA_TWO, JOB)))?.id ?? '';
    const token = await sendLink(w1, id);
    const page = await portal().openPortal(token);
    expect(page?.items.map((i) => [i.listedProfile, i.names])).toEqual([
      [false, [expect.any(String)]],
      [false, [expect.any(String)]],
      [true, []],
    ]);
    const slot = page?.items[2];
    expect(slot?.claim).toBe(LOGIN);
    const answers = [
      ...(page?.items.slice(0, 2).map((i) => answer(i.competencyId, { interview: true })) ?? []),
      answer(slot?.competencyId ?? '', { link: REPOSITORY }),
    ];
    expect(await portal().saveAnswers(token, answers, true)).toBe('sent');
    expect((await as(w1, (ctx) => evidence.getRequest(ctx, id)))?.status).toBe('answered');
    expect(await profileRow(w1, id)).toEqual([
      { expansion_id: slot?.competencyId, link: REPOSITORY, interview: false },
    ]);
    // Opened again as sent, the answer counts among what was sent (and so can be deleted).
    expect((await portal().openPortal(token))?.answers).toContainEqual(
      answer(slot?.competencyId ?? '', { link: REPOSITORY }),
    );
  });

  it("Scenario Outline: The slot follows the upload page's rules", async () => {
    const slot = (await portal().openPortal(onlyToken))?.items[0];
    expect(slot?.listedProfile).toBe(true);
    const key = slot?.competencyId ?? '';
    // Left empty: incomplete, and nothing saved.
    expect(await portal().saveAnswers(onlyToken, [], true)).toBe('incomplete');
    // A file is not what the slot takes; a second answer for it neither.
    expect(await portal().saveAnswers(onlyToken, [answer(key, { fileId: MARIA })], true)).toBe('invalid');
    expect(await portal().saveAnswers(onlyToken, [answer(key), answer(key)], false)).toBe('invalid');
    // An ftp link is refused by the database too (the page refuses it first): nothing is stored.
    await expect(
      portal().saveAnswers(onlyToken, [answer(key, { link: 'ftp://example.com/repo' })], false),
    ).rejects.toThrow();
    expect(await profileRow(w1, onlyId)).toMatchObject([{ link: null, interview: false }]);
    // The interview choice answers it.
    expect(await portal().saveAnswers(onlyToken, [answer(key, { interview: true })], true)).toBe('sent');
    expect(await profileRow(w1, onlyId)).toMatchObject([{ link: null, interview: true }]);
  });

  // SAFETY: mutation check: removed the `request.items.length === 0` early return from ingestAnswered -> this test failed (EvidenceMappingRequested.v1 written)
  // SAFETY: mutation check: ingestAnswered read the listed-profile answer with the claim answers -> this test failed (a link source was queued)
  it('Scenario: The item and its answer count zero until the work is read', async () => {
    // Maria answers her listed-profile-only request with a repository link this time.
    const draft = await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`update evidence.request set status = 'closed' where id = ${onlyId}`),
    ).then(() => as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: MARIA, jobId: JOB })));
    const token = await sendLink(w1, draft.id);
    const key = draft.listedProfile?.expansionId ?? '';
    const evidenceBefore = await as(w1, (ctx) => evidence.listEvidenceForCandidate(ctx, MARIA, JOB));
    expect(await portal().saveAnswers(token, [answer(key, { link: REPOSITORY })], true)).toBe('sent');
    const outboxBefore = await rows<{ type: string }>(w1, sql`select type from evidence.outbox order by type`);
    await withWorkspace(app, w1, (tx) =>
      createRequestAnsweredHandler({ now: () => NOW }).handle(
        tx,
        { requestId: draft.id, candidateId: MARIA, jobId: JOB },
        { workspaceId: w1 } as Envelope,
      ),
    );
    // Nothing to read, nothing mapped, so nothing re-assessed: no new event of any kind (CandidateAssessed.v1 follows a
    // mapping, which needs EvidenceMappingRequested.v1 first).
    expect(await rows<{ type: string }>(w1, sql`select type from evidence.outbox order by type`)).toEqual(outboxBefore);
    expect(await rows(w1, sql`select 1 from evidence.portal_submission where request_id = ${draft.id}`)).toEqual([]);
    expect(await rows(w1, sql`select 1 from evidence.link_read`)).toEqual([]);
    expect(await as(w1, (ctx) => evidence.listEvidenceForCandidate(ctx, MARIA, JOB))).toEqual(evidenceBefore);
    // Nothing is called verified: no evidence item for Maria at all.
    expect(await rows(w1, sql`select 1 from evidence.item where candidate_id = ${MARIA}`)).toEqual([]);
  });

  it('Scenario: The login and the link never leave the database and the page', async () => {
    // One request emailed, as with sending on: its email is queued through the notifications module.
    const EMAILED = '0190d4a2-0000-7000-8000-00000000d00e';
    await listedProfile(w1, EMAILED);
    const notifications = createNotifications({
      encryptionKey: randomBytes(32).toString('base64'),
      origin: 'https://credalent.example',
      synthetic: true,
      now: () => NOW,
    });
    await as(w1, async (ctx) => {
      const draft = await evidence.createDraftRequest(ctx, { candidateId: EMAILED, jobId: JOB });
      await evidence.sendRequest(ctx, draft.id, { message: 'Hi Maria, a link please.', followUp: true }, (sent) =>
        notifications.queueEmail(
          { tx: ctx.tx, workspaceId: ctx.workspaceId },
          {
            template: 'evidence-request',
            to: 'maria.santos@example.com',
            causedBy: sent.request.id,
            sender: { name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo' },
            data: {
              jobTitle: 'Senior AI Engineer',
              message: 'Hi Maria, a link please.',
              link: `https://credalent.example/r/${sent.portalToken}`,
              deleteUrl: 'https://credalent.example/l/delete/signed-token',
            },
          },
        ),
      );
    });
    const queued = await rows(w1, sql`select * from notifications.message`);
    expect(queued).toHaveLength(1);
    const out = JSON.stringify([
      ...spies.flatMap((spy) => spy.mock.calls),
      await rows(w1, sql`select payload from evidence.outbox`),
      await rows(w1, sql`select payload from notifications.outbox`),
      queued,
      await rows(w1, sql`select before, after from audit.entry`),
    ]);
    expect(out).not.toContain(LOGIN);
    expect(out).not.toContain('rag-eval-harness');
    // The page's link is the opaque token only.
    expect(onlyToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});

describe('Scenario: Another workspace cannot read the listed-profile item or its answer', () => {
  // SAFETY: mutation check: ALTER POLICY request_profile_item_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (W2 saw W1's items)
  it('row-level security returns no listed-profile item and no answer with the workspace filter removed', async () => {
    expect((await rows(w1, sql`select * from evidence.request_profile_item`)).length).toBeGreaterThan(0);
    expect(await rows(w2, sql`select * from evidence.request_profile_item`)).toEqual([]);
  });

  it("the request read in W2 finds no item, and W2's upload-page token cannot save an answer to W1's", async () => {
    const [own] = await rows<{ request_id: string; expansion_id: string }>(
      w1,
      sql`select request_id, expansion_id from evidence.request_profile_item limit 1`,
    );
    expect(await as(w2, (ctx) => evidence.getRequest(ctx, own?.request_id ?? ''))).toBeNull();
    const theirs = await as(w2, (ctx) => evidence.createDraftRequest(ctx, { candidateId: MARIA, jobId: JOB }));
    const token = await sendLink(w2, theirs.id);
    const before = await profileRow(w1, own?.request_id ?? '');
    expect(await portal().saveAnswers(token, [answer(own?.expansion_id ?? '', { link: REPOSITORY })], false)).toBe(
      'invalid',
    );
    expect(await profileRow(w1, own?.request_id ?? '')).toEqual(before);
  });
});

describe('Scenario: Only people who may request evidence for the job can draft or send it', () => {
  // SAFETY: mutation check: removed `await authorize(ctx, 'candidate.create')` from createDraftRequest -> this test failed
  it('a hiring owner is refused, and no request or item is created', async () => {
    const CANDIDATE = '0190d4a2-0000-7000-8000-00000000d00d';
    await listedProfile(w1, CANDIDATE);
    await expect(
      as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: CANDIDATE, jobId: JOB }), CAMILLE),
    ).rejects.toThrow('Forbidden');
    expect(await rows(w1, sql`select 1 from evidence.request where candidate_id = ${CANDIDATE}`)).toEqual([]);
    const draft = await as(w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: CANDIDATE, jobId: JOB }));
    await expect(
      as(
        w1,
        (ctx) =>
          evidence.sendRequests(ctx, [{ requestId: draft.id, message: 'Hi,', followUp: false, channel: 'link' }]),
        CAMILLE,
      ),
    ).rejects.toThrow('Forbidden');
    expect((await as(w1, (ctx) => evidence.getRequest(ctx, draft.id)))?.status).toBe('draft');
  });
});
