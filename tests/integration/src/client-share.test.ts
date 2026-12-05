import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AssessmentContract } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { ClientShares, ClientView, DecisionsContract } from '@credalent/decisions';
import { createClientShares, createDecisions } from '@credalent/decisions/composition';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { createIntake } from '@credalent/intake/composition';
import type { JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces, workspaceActiveAsSystem } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

// AIV-P2-013: a decision pack shared with a client by a secure, expiring, revocable link, against real PostgreSQL as
// the non-owner aivera_app role and, for the token lookup, aivera_public (ADR-004, ADR-005). Synthetic cast only
// (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin, creator of W1
const ZAID = '0190d4a2-0000-7000-8000-000000002a1d'; // recruiter
const HASSAN = '0190d4a2-0000-7000-8000-0000000a55a0'; // hiring owner named on Senior AI Engineer
const OMAR = '0190d4a2-0000-7000-8000-00000000a6e0'; // admin, creator of W2
const LINA = '0190d4a2-0000-7000-8000-0000000011aa'; // interviewer, granted Senior AI Engineer in the 403 scenario
const NOW = new Date('2026-11-17T08:00:00.000Z');
const DAY = 86_400_000;
const CPO = { name: 'CPO, Payments', email: 'cpo.payments@example.com' };

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;
let jobs: JobsContract;
let intake: IntakeContract;
let evidence: EvidenceContract;
let assessment: AssessmentContract;
let decisions: DecisionsContract;
let shares: ClientShares;
let clock = NOW;
let w1: string;
let w2: string;
let jobId: string;
let sara: string;
let packId: string;
/** Sara's stage once the pack is made, before any client sends anything. */
let saraStage: string | undefined;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const now = () => clock;
/** `query` in W1 as the app role, past the module. */
const raw = (query: ReturnType<typeof sql>) => withWorkspace(app, w1, (tx) => tx.execute(query));
const hashOf = (token: string) => createHash('sha256').update(token).digest('hex');

/** The client read model as the web app builds it from the preview: summaries and scores, no file or contact field. */
const view = () => ({
  name: 'Round 2 shortlist: Senior AI Engineer',
  job: 'Senior AI Engineer',
  members: [{ candidateId: sara, name: 'Sara Al Qahtani', backedScore: 68, upperBound: 84 }],
});
/** One recipient's link, as most scenarios need. */
const share = (userId = ZAID, over: Partial<{ view: ClientView }> = {}) =>
  as(userId, w1, async (ctx) => {
    const [link] = (await decisions.sharePack(ctx, { packId, recipients: [{ ...CPO, view: over.view ?? view() }] }))
      .links;
    if (!link) throw new Error('No link was made');
    return link;
  });
/** A share with several recipients, each with the same view (AIV-P1-218). */
const shareWith = (recipients: { name: string; email: string }[], alongside?: () => Promise<void>) =>
  as(ZAID, w1, (ctx) =>
    decisions.sharePack(ctx, { packId, recipients: recipients.map((r) => ({ ...r, view: view() })) }, alongside),
  );

const shareRows = () => admin.execute<Record<string, unknown>>(sql`select * from decisions.pack_share`);
const packAudits = (action: string) =>
  admin.execute<{ actor_type: string; actor_id: string; note: string | null; after: Record<string, unknown> }>(
    sql`select actor_type, actor_id, note, after from audit.entry where action = ${action} order by occurred_at, id`,
  );

/** Everything that could reach a candidate: notifications.* and every outbox but the decisions one. */
async function sideEffects() {
  const tables = await admin.execute<{ name: string }>(sql`
    select schemaname || '.' || tablename as name from pg_tables
    where schemaname = 'notifications' or (tablename = 'outbox' and schemaname <> 'decisions') order by 1`);
  const counts: Record<string, number> = {};
  for (const { name } of tables)
    counts[name] = Number(
      (await admin.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.raw(name)}`))[0]?.n,
    );
  return counts;
}

/** Sara's stage on the job now, as intake lists it. */
const stageOfSara = async () =>
  (await as(ALEX, w1, (ctx) => intake.listApplicationsForJob(ctx, jobId))).find((a) => a.personId === sara)?.stage;
/** `query` as aivera_public, the role the token lookup switches to, with `hash` set as the lookup sets it. */
const asPublic = (query: ReturnType<typeof sql>, hash?: string) =>
  app.transaction(async (tx) => {
    await tx.execute(sql`set local role aivera_public`);
    if (hash) await tx.execute(sql`select set_config('app.pack_share_token_hash', ${hash}, true)`);
    return tx.execute(query);
  });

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
  jobs = createJobs(workspaces, audit, now);
  intake = createIntake(workspaces, createCandidates(workspaces, now), jobs, displayNamesInWorkspace, audit, now);
  evidence = createEvidence(workspaces, audit, now);
  assessment = createAssessment(workspaces, audit, jobs, now);
  decisions = createDecisions(workspaces, jobs, assessment, audit, now);
  shares = createClientShares({ db: app, audit, workspaceActive: workspaceActiveAsSystem, now });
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
  ({ id: jobId } = await as(ALEX, w1, (ctx) =>
    jobs.createJob(ctx, {
      title: 'Senior AI Engineer',
      jobType: 'ai_llm_engineering',
      description: 'Senior AI Engineer, synthetic.',
      synthetic: true,
      hiringOwnerUserId: HASSAN,
    }),
  ));
  await as(ALEX, w1, async (ctx) => {
    const saved = await jobs.saveRubric(ctx, jobId, {
      successStatement: 'Ships reliable AI features.',
      competencies: [
        {
          name: 'LLM systems in production',
          evidenceExpected: 'A repository',
          weightPercent: 100,
          levelNeeded: 3,
          type: 'mandatory',
          origin: 'from_description',
        },
      ],
    });
    const sent = await jobs.submitRubric(ctx, saved.id);
    await jobs.approveRubric(ctx, sent.id, sent.revision);
  });
  const rubric = await withWorkspace(app, w1, (tx) => createApprovedRubricReads().approvedRubric(tx, w1, jobId));
  if (!rubric) throw new Error('No approved rubric');
  sara = await as(ALEX, w1, async (ctx) => {
    const { personId } = await intake.receiveApplication(ctx, {
      jobId,
      person: {
        displayName: 'Sara Al Qahtani',
        identifiers: [{ type: 'email', value: 'sara.alqahtani@example.com' }],
        synthetic: true,
      },
      source: 'careers_page',
    });
    await evidence.recordEvidence(ctx, {
      candidateId: personId,
      source: {
        kind: 'document',
        label: 'Write-up',
        url: null,
        blobFileId: null,
        capturedAt: NOW,
        checkedAt: NOW,
        checkMethod: 'Reference call',
      },
      items: [
        {
          excerpt: 'Synthetic work sample',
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
  ({ packId } = await as(ZAID, w1, (ctx) =>
    decisions.createPack(ctx, {
      reason: 'Shortlist for the hiring decision',
      jobId,
      name: 'Round 2 shortlist: Senior AI Engineer',
      members: [{ candidateId: sara }],
    }),
  ));
  saraStage = await stageOfSara();
}, 180_000);

beforeEach(() => {
  clock = NOW;
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Share with a client', () => {
  it('Scenario: Send the link: one link, expiring after the workspace setting, audited with who, with whom and when', async () => {
    const before = (await packAudits('pack.shared')).length;
    const { shareId, token, expiresAt } = await share();
    expect(expiresAt).toEqual(new Date(NOW.getTime() + 14 * DAY));
    const [entry] = (await packAudits('pack.shared')).slice(before);
    expect(entry).toEqual({
      actor_type: 'user',
      actor_id: ZAID,
      note: 'CPO, Payments',
      after: { jobId, shareId, expiresAt: expiresAt.toISOString() },
    });
    await expect(shares.openShare(token)).resolves.toMatchObject({ status: 'open', shareId });
  });

  it('Scenario: Token is not guessable or stored in plain: 256 bits, only its hash stored', async () => {
    const { shareId, token } = await share();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const [row] = await admin.execute<Record<string, unknown>>(
      sql`select * from decisions.pack_share where id = ${shareId}`,
    );
    expect(row?.['token_hash']).toBe(hashOf(token));
    expect(JSON.stringify(row)).not.toContain(token);
  });

  // SAFETY: mutation check: shareDays returned 14 instead of the setting -> this test failed (expected 7 days)
  it('a change to clientShareLinkDays applies to links made after it only', async () => {
    const earlier = await share();
    await as(ALEX, w1, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 7 }));
    const later = await share();
    await as(ALEX, w1, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 14 }));
    expect(later.expiresAt).toEqual(new Date(NOW.getTime() + 7 * DAY));
    const listed = await as(ZAID, w1, (ctx) => decisions.listShares(ctx, packId));
    expect(listed.find((s) => s.id === earlier.shareId)?.expiresAt).toEqual(new Date(NOW.getTime() + 14 * DAY));
  });

  it('the email is queued in the share transaction: a failure there stores no link and no audit entry', async () => {
    const [rows, audits] = [(await shareRows()).length, (await packAudits('pack.shared')).length];
    await expect(
      as(ZAID, w1, (ctx) =>
        decisions.sharePack(ctx, { packId, recipients: [{ ...CPO, view: view() }] }, async () => {
          throw new Error('queue failed');
        }),
      ),
    ).rejects.toThrow('queue failed');
    expect([(await shareRows()).length, (await packAudits('pack.shared')).length]).toEqual([rows, audits]);
  });

  // SAFETY: mutation check: removed the carriesRawFileOrContact check from sharePack -> this test failed (the link was stored)
  it.each([
    ['a CV file URL', { cvUrl: 'https://stcredalentdev.blob.core.windows.net/cv/sara.pdf?sv=2024&sig=x' }],
    ['the candidate email', { email: 'sara.alqahtani@example.com' }],
    ['the candidate phone', { phone: '+971 50 123 4567' }],
  ])(
    'Scenario: Summaries and sources, not raw files: a view with %s is refused, storing nothing',
    async (_w, extra) => {
      const rows = (await shareRows()).length;
      const leaky = { ...view(), members: [{ candidateId: sara, ...extra }] };
      await expect(share(ZAID, { view: leaky })).rejects.toMatchObject({ code: 'raw_data_in_view' });
      expect(await shareRows()).toHaveLength(rows);
    },
  );

  // SAFETY: mutation check: removed authorize(ctx, 'pack.prepare', job) from preparing() -> this test failed (Hassan's link was stored)
  it('Scenario: Only those who prepare packs may share: a hiring owner or an interviewer is refused (403), nothing stored', async () => {
    await as(ALEX, w1, async (ctx) => {
      await ctx.tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LINA}, 'interviewer', 'active')`,
      );
      await workspaces.grantJobAccess(ctx, { userId: LINA, jobId });
    });
    const rows = (await shareRows()).length;
    await expect(share(HASSAN)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(share(LINA)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await shareRows()).toHaveLength(rows);
    const { shareId } = await share();
    await expect(as(HASSAN, w1, (ctx) => decisions.revokeShare(ctx, shareId))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('The client opens the link', () => {
  it('a live link opens the view as stored, records the open and audits it as the client', async () => {
    const { shareId, token } = await share();
    clock = new Date(NOW.getTime() + DAY);
    expect(await shares.openShare(token)).toEqual({
      status: 'open',
      shareId,
      clientName: 'CPO, Payments',
      view: view(),
      sharedAt: NOW,
      expiresAt: new Date(NOW.getTime() + 14 * DAY),
      respondedAt: null,
      responses: [],
      decided: false,
    });
    const [row] = await admin.execute<{ last_opened_at: Date }>(
      sql`select last_opened_at from decisions.pack_share where id = ${shareId}`,
    );
    expect(new Date(String(row?.last_opened_at))).toEqual(clock);
    expect((await packAudits('pack.share_opened')).at(-1)).toEqual({
      actor_type: 'client',
      actor_id: shareId,
      note: null,
      after: { shareId },
    });
  });

  // SAFETY: mutation check: shareState returned 'active' past expiresAt -> this test failed (the link opened)
  it('Scenario Outline: Invalid links (expired): no candidate data', async () => {
    const { token } = await share();
    clock = new Date(NOW.getTime() + 14 * DAY);
    expect(await shares.openShare(token)).toEqual({ status: 'expired' });
  });

  // SAFETY: mutation check: removed the revokedAt branch from shareState -> this test failed (the link still opened)
  it('Scenario: Revoke: the next open reads revoked; a second revoke changes and audits nothing', async () => {
    const { shareId, token } = await share();
    const before = (await packAudits('pack.share_revoked')).length;
    await as(ZAID, w1, (ctx) => decisions.revokeShare(ctx, shareId));
    await as(ZAID, w1, (ctx) => decisions.revokeShare(ctx, shareId));
    expect(await shares.openShare(token)).toEqual({ status: 'revoked' });
    expect((await packAudits('pack.share_revoked')).slice(before)).toEqual([
      { actor_type: 'user', actor_id: ZAID, note: null, after: { jobId, shareId } },
    ]);
    const listed = await as(ZAID, w1, (ctx) => decisions.listShares(ctx, packId));
    expect(listed.find((s) => s.id === shareId)?.state).toBe('revoked');
  });

  it('Scenario Outline: Invalid links (unknown): a malformed or unknown token opens nothing', async () => {
    expect(await shares.openShare('not-a-token')).toEqual({ status: 'unknown' });
    expect(await shares.openShare('A'.repeat(43))).toEqual({ status: 'unknown' });
  });
});

// AIV-P2-014: the client chooses Interview, Hold or Pass for each candidate on the link, once.
describe('The client sends decisions', () => {
  const ARJUN = '0190d4a2-0000-7000-8000-0000000a7100';
  const HUDA = '0190d4a2-0000-7000-8000-0000000a7200';
  const three = () => ({
    ...view(),
    members: [{ candidateId: sara }, { candidateId: ARJUN }, { candidateId: HUDA }],
  });
  const sent = () => [
    { candidateId: sara, choice: 'interview' },
    { candidateId: HUDA, choice: 'interview' },
    { candidateId: ARJUN, choice: 'hold', feedback: 'Arjun: ask about on-call' },
  ];

  // SAFETY: mutation check: enqueued an EmailQueued.v1 in notifications.outbox in markResponded -> this test failed (an email was queued)
  it('Scenario: Send decisions: stored as the client said them, audited as the client, and no message to any candidate', async () => {
    const { shareId, token } = await share(ZAID, { view: three() });
    const before = await sideEffects();
    clock = new Date(NOW.getTime() + DAY);
    expect(await shares.respond(token, sent())).toEqual({ status: 'sent', respondedAt: clock });
    expect(await sideEffects()).toEqual(before);
    const opened = await shares.openShare(token);
    expect(opened).toMatchObject({ status: 'open', respondedAt: clock });
    expect(
      opened.status === 'open' && opened.responses.toSorted((a, b) => a.candidateId.localeCompare(b.candidateId)),
    ).toEqual(
      [
        { candidateId: sara, choice: 'interview', feedback: null, willJoin: false, times: [] },
        { candidateId: ARJUN, choice: 'hold', feedback: 'Arjun: ask about on-call', willJoin: false, times: [] },
        { candidateId: HUDA, choice: 'interview', feedback: null, willJoin: false, times: [] },
      ].toSorted((a, b) => a.candidateId.localeCompare(b.candidateId)),
    );
    expect((await packAudits('pack.client_responded')).at(-1)).toEqual({
      actor_type: 'client',
      actor_id: shareId,
      note: null,
      after: { shareId, count: 3 },
    });
  });

  it('Scenario: Every candidate needs a choice: names who has none and stores nothing', async () => {
    const { token } = await share(ZAID, { view: three() });
    expect(await shares.respond(token, sent().slice(0, 2))).toEqual({ status: 'incomplete', missing: [ARJUN] });
    expect(await shares.openShare(token)).toMatchObject({ respondedAt: null, responses: [] });
  });

  // SAFETY: mutation check: removed the respondedAt check from respond -> this test failed (a second send was taken)
  it('Scenario: One submission per link: a second send, at once or later, is refused and changes nothing', async () => {
    const { token } = await share(ZAID, { view: three() });
    const outcomes = await Promise.all([1, 2].map(() => shares.respond(token, sent())));
    expect(outcomes.map((o) => o.status).toSorted()).toEqual(['already_sent', 'sent']);
    expect(await shares.respond(token, sent())).toEqual({ status: 'already_sent' });
  });

  it('refuses a candidate the client was not shown, a choice outside the three, or feedback over 1,000 characters', async () => {
    const { token } = await share(ZAID, { view: three() });
    const stranger = { candidateId: '0190d4a2-0000-7000-8000-0000000a7300', choice: 'pass' };
    expect(await shares.respond(token, [...sent(), stranger])).toEqual({ status: 'invalid' });
    expect(await shares.respond(token, [{ ...sent()[0], choice: 'hire' }, ...sent().slice(1)])).toEqual({
      status: 'invalid',
    });
    expect(await shares.respond(token, [{ ...sent()[0], feedback: 'x'.repeat(1001) }, ...sent().slice(1)])).toEqual({
      status: 'invalid',
    });
    expect(await shares.openShare(token)).toMatchObject({ respondedAt: null });
  });

  it('an expired or revoked link takes no choices', async () => {
    const { shareId, token } = await share(ZAID, { view: three() });
    clock = new Date(NOW.getTime() + 14 * DAY);
    expect(await shares.respond(token, sent())).toEqual({ status: 'expired' });
    clock = NOW;
    await as(ZAID, w1, (ctx) => decisions.revokeShare(ctx, shareId));
    expect(await shares.respond(token, sent())).toEqual({ status: 'revoked' });
  });

  it('the app role may not change or delete a choice', async () => {
    const { token, shareId } = await share(ZAID, { view: three() });
    await shares.respond(token, sent());
    await expect(
      raw(sql`update decisions.client_response set choice = 'pass' where share_id = ${shareId}`),
    ).rejects.toThrow(/42501/);
    await expect(raw(sql`delete from decisions.client_response where share_id = ${shareId}`)).rejects.toThrow(/42501/);
  });

  // SAFETY: mutation check: ALTER TABLE decisions.client_response DISABLE ROW LEVEL SECURITY -> this test failed (W1 rows read in W2)
  it('RLS alone: in W2 with no WHERE clause no W1 choice comes back, and none without a workspace', async () => {
    const { token } = await share(ZAID, { view: three() });
    await shares.respond(token, sent());
    const inW2 = await withWorkspace(app, w2, (tx) => tx.execute(sql`select 1 from decisions.client_response`));
    expect(inW2).toHaveLength(0);
    expect(await app.execute(sql`select 1 from decisions.client_response`)).toHaveLength(0);
  });
});

// AIV-P2-015: what the client sent reaches the recruiter who shared the link; nothing moves a stage.
describe('Client decisions return to the recruiter', () => {
  const ARJUN = '0190d4a2-0000-7000-8000-0000000a7100';
  const two = () => ({ ...view(), members: [{ candidateId: sara }, { candidateId: ARJUN }] });
  const chosen = () => [
    { candidateId: sara, choice: 'interview' },
    { candidateId: ARJUN, choice: 'hold', feedback: 'Arjun: ask about on-call' },
  ];

  it('Scenarios: Desk and Waiting on others: a link waits on the client until they respond, then reads received', async () => {
    const { shareId, token } = await share(ZAID, { view: two() });
    const mine = () => as(ZAID, w1, (ctx) => decisions.listMyClientLinks(ctx));
    expect((await mine()).find((l) => l.id === shareId)).toMatchObject({ respondedAt: null, state: 'active', jobId });
    await shares.respond(token, chosen());
    expect((await mine()).find((l) => l.id === shareId)?.respondedAt).toEqual(clock);
    // Another member's desk and a hiring owner's hold none of Zaid's links.
    expect((await as(ALEX, w1, (ctx) => decisions.listMyClientLinks(ctx))).some((l) => l.id === shareId)).toBe(false);
    expect(await as(HASSAN, w1, (ctx) => decisions.listMyClientLinks(ctx))).toEqual([]);
  });

  it("Scenario: Pack shows the client view: each choice and its feedback on the pack's links", async () => {
    const { shareId, token } = await share(ZAID, { view: two() });
    await shares.respond(token, chosen());
    const listed = (await as(ZAID, w1, (ctx) => decisions.listShares(ctx, packId))).find((l) => l.id === shareId);
    expect(listed?.responses.toSorted((a, b) => a.candidateId.localeCompare(b.candidateId))).toEqual(
      [
        { candidateId: sara, choice: 'interview', feedback: null, willJoin: false, times: [] },
        { candidateId: ARJUN, choice: 'hold', feedback: 'Arjun: ask about on-call', willJoin: false, times: [] },
      ].toSorted((a, b) => a.candidateId.localeCompare(b.candidateId)),
    );
  });

  it('Scenario: Duplicate event: the email is queued once, with the one send; a repeated send queues nothing more', async () => {
    const { token } = await share(ZAID, { view: two() });
    const queued: string[] = [];
    const alongside = async (_tx: unknown, s: { id: string; sharedBy: string; jobId: string }) => {
      queued.push(`${s.id}:${s.sharedBy}:${s.jobId}`);
    };
    await Promise.all([1, 2].map(() => shares.respond(token, chosen(), alongside)));
    await shares.respond(token, chosen(), alongside);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.endsWith(`:${ZAID}:${jobId}`)).toBe(true);
  });

  // SAFETY: mutation check: set intake.application stage to round2_shortlist in markResponded -> this test failed (the stage moved)
  it('Scenario: Client choice does not change stages: after every send so far, Sara is where intake put her', async () => {
    const { token } = await share(ZAID, { view: two() });
    await shares.respond(token, chosen());
    expect(await stageOfSara()).toBe(saraStage);
  });
});

// AIV-P1-269: Simple mode's page answers Interview, Not now (`hold`) or Question, a question with its text.
describe('The client answers in Simple mode', () => {
  const DANIEL = '0190d4a2-0000-7000-8000-0000000a7400';
  const HESSA = '0190d4a2-0000-7000-8000-0000000a7500';
  const three = () => ({
    ...view(),
    members: [{ candidateId: sara }, { candidateId: DANIEL }, { candidateId: HESSA }],
  });
  const answers = (question: string | null = 'Has she led a payments test plan?') => [
    { candidateId: sara, choice: 'interview' },
    { candidateId: DANIEL, choice: 'hold' },
    { candidateId: HESSA, choice: 'question', feedback: question },
  ];

  // SAFETY: mutation check: set intake.application stage to round2_shortlist in markResponded -> this test failed (the stage moved)
  it('Scenario: Answers are recorded once with the question text, and change no stage and contact no one', async () => {
    const { token } = await share(ZAID, { view: three() });
    const before = await sideEffects();
    expect(await shares.respond(token, answers())).toMatchObject({ status: 'sent' });
    const opened = await shares.openShare(token);
    expect(opened.status === 'open' && opened.responses.find((r) => r.candidateId === HESSA)).toEqual({
      candidateId: HESSA,
      choice: 'question',
      feedback: 'Has she led a payments test plan?',
      willJoin: false,
      times: [],
    });
    expect(await sideEffects()).toEqual(before);
    expect(await stageOfSara()).toBe(saraStage);
    expect(await shares.respond(token, answers())).toEqual({ status: 'already_sent' });
  });

  // SAFETY: mutation check: removed the question refine from responsesInput -> this test failed (the empty question was stored)
  it('Scenario Outline: a Question with no text is refused and nothing is stored', async () => {
    const { token } = await share(ZAID, { view: three() });
    expect(await shares.respond(token, answers(null))).toEqual({ status: 'invalid' });
    expect(await shares.respond(token, answers('   '))).toEqual({ status: 'invalid' });
    expect(await shares.openShare(token)).toMatchObject({ respondedAt: null, responses: [] });
  });

  it('the database refuses a question with no text, whatever the module checked', async () => {
    const { shareId } = await share(ZAID, { view: three() });
    await expect(
      raw(sql`insert into decisions.client_response (workspace_id, share_id, candidate_id, choice)
        values (${w1}, ${shareId}, ${HESSA}, 'question')`),
    ).rejects.toThrow(/client_response_question_check|23514/);
  });
});

describe('Workspace isolation', () => {
  it("another workspace's admin cannot see, list or revoke W1's link", async () => {
    const { shareId, token } = await share();
    await expect(as(OMAR, w2, (ctx) => decisions.revokeShare(ctx, shareId))).rejects.toMatchObject({
      code: 'share_not_found',
    });
    await expect(as(OMAR, w2, (ctx) => decisions.listShares(ctx, packId))).rejects.toMatchObject({
      code: 'pack_not_found',
    });
    expect(await shares.openShare(token)).toMatchObject({ status: 'open' });
  });

  // SAFETY: mutation check: ALTER TABLE decisions.pack_share DISABLE ROW LEVEL SECURITY -> this test failed (W1 rows read in W2)
  it('RLS alone: in W2 with no WHERE clause no W1 link comes back, and none without a workspace', async () => {
    await share();
    const inW2 = await withWorkspace(app, w2, (tx) => tx.execute(sql`select id from decisions.pack_share`));
    expect(inW2).toHaveLength(0);
    expect(await app.execute(sql`select id from decisions.pack_share`)).toHaveLength(0);
  });

  // SAFETY: mutation check: pack_share_public_read put back to USING (current_user = 'aivera_public') -> this test failed
  it('aivera_public cannot list the links: with no hash set it sees no row, with a hash only that one', async () => {
    const { shareId, token } = await share();
    const count = sql`select count(*)::int as n, min(id::text) as id from decisions.pack_share`;
    expect([...(await asPublic(count))]).toEqual([{ n: 0, id: null }]);
    expect([...(await asPublic(count, hashOf(token)))]).toEqual([{ n: 1, id: shareId }]);
  });

  // 42501: insufficient_privilege.
  it("aivera_public reads only the hash, workspace and id: never the view, the client's address or the pack", async () => {
    await expect(asPublic(sql`select view from decisions.pack_share`)).rejects.toThrow(/42501/);
    await expect(asPublic(sql`select client_email from decisions.pack_share`)).rejects.toThrow(/42501/);
    await expect(asPublic(sql`select name from decisions.pack`)).rejects.toThrow(/42501/);
  });

  it('the app role may not delete a link or rewrite its view or expiry', async () => {
    const { shareId } = await share();
    await expect(raw(sql`delete from decisions.pack_share where id = ${shareId}`)).rejects.toThrow(/42501/);
    await expect(
      raw(sql`update decisions.pack_share set expires_at = now() + interval '1 year' where id = ${shareId}`),
    ).rejects.toThrow(/42501/);
  });
});

// AIV-P1-218: the decided pack goes to the hiring owner or a group, one expiring link each, all or nothing.
describe('Share the decided pack with several people', () => {
  const people = [
    { name: 'Hassan Barakat', email: 'hassan.barakat@example.com' },
    CPO,
    { name: 'Panel lead', email: 'panel.lead@example.com' },
  ];

  it('Scenario: Several recipients: three rows, three emails and three pack.shared entries with names as notes', async () => {
    const [rows, audits] = [(await shareRows()).length, (await packAudits('pack.shared')).length];
    const queued: string[] = [];
    const { links } = await as(ZAID, w1, (ctx) =>
      decisions.sharePack(ctx, { packId, recipients: people.map((r) => ({ ...r, view: view() })) }, async (made) => {
        queued.push(made.clientEmail);
      }),
    );
    expect(links.map((l) => l.clientName)).toEqual(people.map((p) => p.name));
    expect(new Set(links.map((l) => l.token)).size).toBe(3);
    expect(links.every((l) => l.expiresAt.getTime() === NOW.getTime() + 14 * DAY)).toBe(true);
    expect(queued).toEqual(people.map((p) => p.email));
    expect(await shareRows()).toHaveLength(rows + 3);
    const entries = (await packAudits('pack.shared')).slice(audits);
    // One entry per recipient, the same instant: compared in name order.
    expect(entries.map((e) => [e.actor_id, e.note]).toSorted()).toEqual(people.map((p) => [ZAID, p.name]).toSorted());
    // No address in any audit note.
    expect(JSON.stringify(entries)).not.toMatch(/@example\.com/);
  });

  // SAFETY: mutation check: dropped .refine(hasDuplicateEmail) from shareInputSchema -> this test failed (two links stored)
  it('Scenario: One bad recipient sends nothing: an invalid or repeated address, or a failure on the third, stores no link or audit entry', async () => {
    const [rows, audits] = [(await shareRows()).length, (await packAudits('pack.shared')).length];
    await expect(shareWith([CPO, { name: 'Panel lead', email: 'not-an-address' }])).rejects.toThrow();
    await expect(shareWith([CPO, { name: 'Again', email: 'CPO.Payments@example.com' }])).rejects.toThrow();
    let n = 0;
    await expect(
      shareWith(people, async () => {
        if (++n === 3) throw new Error('queue failed');
      }),
    ).rejects.toThrow('queue failed');
    expect([(await shareRows()).length, (await packAudits('pack.shared')).length]).toEqual([rows, audits]);
  });

  // SAFETY: mutation check: removed the decided check from respond -> this test failed (the reply was taken)
  it('Scenario: Recipients only review a decided pack: the link says decided, and a reply is refused, storing nothing', async () => {
    const { packId: decidedPack } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId,
        name: 'Round 3 shortlist',
        members: [{ candidateId: sara }],
      }),
    );
    await as(ZAID, w1, (ctx) =>
      decisions.recordDecisions(ctx, {
        packId: decidedPack,
        decisions: [{ candidateId: sara, decision: 'hold', note: 'Waiting on the Round 2 slots.' }],
      }),
    );
    const [link] = (
      await as(ZAID, w1, (ctx) =>
        decisions.sharePack(ctx, { packId: decidedPack, recipients: [{ ...CPO, view: view() }] }),
      )
    ).links;
    if (!link) throw new Error('No link was made');
    expect(await shares.openShare(link.token)).toMatchObject({ status: 'open', decided: true });
    expect(await shares.respond(link.token, [{ candidateId: sara, choice: 'interview' }])).toEqual({
      status: 'decided',
    });
    const [row] = await admin.execute<{ responded_at: Date | null; choices: number }>(
      sql`select responded_at, (select count(*)::int from decisions.client_response where share_id = ${link.shareId})
        as choices from decisions.pack_share where id = ${link.shareId}`,
    );
    expect(row).toEqual({ responded_at: null, choices: 0 });
  });
});

// AIV-P1-282: with Interview, the hiring owner may say they will join it and when; optional, with Interview only.
describe('AIV-P1-282: the hiring owner says they will join the interview', () => {
  const LUKAS = '0190d4a2-0000-7000-8000-0000000a7600';
  const TUE_10_12 = { start: '2026-12-09T06:00:00.000Z', end: '2026-12-09T08:00:00.000Z' }; // Tue 9 Dec, 10:00-12:00 Dubai
  const two = () => ({ ...view(), members: [{ candidateId: sara }, { candidateId: LUKAS }] });

  it('Scenario: Choose Interview and join: the flag and the time are stored with the answer', async () => {
    const { token } = await share(ZAID, { view: two() });
    expect(
      await shares.respond(token, [
        { candidateId: sara, choice: 'interview', willJoin: true, times: [TUE_10_12] },
        { candidateId: LUKAS, choice: 'hold' },
      ]),
    ).toMatchObject({ status: 'sent' });
    const opened = await shares.openShare(token);
    expect(opened.status === 'open' && opened.responses).toEqual(
      expect.arrayContaining([
        { candidateId: sara, choice: 'interview', feedback: null, willJoin: true, times: [TUE_10_12] },
        { candidateId: LUKAS, choice: 'hold', feedback: null, willJoin: false, times: [] },
      ]),
    );
  });

  it.each([
    ['joining with Not now', { candidateId: sara, choice: 'hold', willJoin: true }],
    [
      'a time that ends before it starts',
      { candidateId: sara, choice: 'interview', times: [{ start: TUE_10_12.end, end: TUE_10_12.start }] },
    ],
    ['four times', { candidateId: sara, choice: 'interview', times: [TUE_10_12, TUE_10_12, TUE_10_12, TUE_10_12] }],
  ])('%s is refused and nothing is stored', async (_, answer) => {
    const { token } = await share(ZAID, { view: two() });
    expect(await shares.respond(token, [answer, { candidateId: LUKAS, choice: 'hold' }])).toEqual({
      status: 'invalid',
    });
    expect(await shares.openShare(token)).toMatchObject({ respondedAt: null, responses: [] });
  });

  // SAFETY: mutation check: dropped constraint client_response_join_check -> this test failed (the row was stored)
  it('the database refuses joining with any answer but Interview, whatever the module checked', async () => {
    const { shareId } = await share(ZAID, { view: two() });
    await expect(
      raw(sql`insert into decisions.client_response (workspace_id, share_id, candidate_id, choice, will_join)
        values (${w1}, ${shareId}, ${LUKAS}, 'hold', true)`),
    ).rejects.toThrow(expect.objectContaining({ code: '23514', constraint: 'client_response_join_check' }));
  });
});
