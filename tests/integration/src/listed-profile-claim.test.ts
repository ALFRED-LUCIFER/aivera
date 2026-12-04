import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAiClient, fakeProvider, memoryTokenBudget } from '@credalent/ai';
import type { AssessmentContract } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { createConsumer, type Delivery } from '@credalent/db/consumer';
import { GitHubProfileExpandRequestedV1, type EvidenceContract } from '@credalent/evidence';
import { createEvidence, createProfileExpansionHandler, EVIDENCE_QUEUE } from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { createApplicationReads, createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { log } from '@credalent/observability';
import { ForbiddenError, type Role, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { sql } from 'drizzle-orm';
import { http, HttpResponse } from 'msw';
import { setupServer } from 'msw/node';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { receiveConfirmed } from './confirmedBatch.ts';
import { failUnmocked } from './unmocked.ts';

// AIV-P1-179 acceptance scenarios: a GitHub profile a CV lists that the worker's expansion (AIV-P1-112) settles
// `not_expandable` is a claim on the evidence profile, read from `evidence.profile_expansion`, against real PostgreSQL
// as aivera_app. The expansion runs end to end through the worker's handler, with GitHub answered by msw on a
// synthetic host, so nothing reaches the internet. Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of the demo workspace
const CAMILLE = '0190d4a2-0000-7000-8000-0000000052ca'; // hiring owner of Senior Product Manager, Payments only
const OMAR = '0190d4a2-0000-7000-8000-0000000052cc'; // admin of Gulf Talent Partners
const NOW = new Date('2026-11-20T09:00:00.000Z');
const API = 'https://api.github.credalent.example';
const NO_SUCH_USER = 'maria-santos-credalent-example';
const ORGANISATION = 'meridian-credalent-example';
const READABLE = 'maria-readable-credalent-example';

const users = new Map<string, { type: 'User' | 'Organization'; repos: string[] }>([
  [ORGANISATION, { type: 'Organization', repos: ['product-1', 'product-2'] }],
  [READABLE, { type: 'User', repos: ['rag-notebook', 'vector-cache'] }],
]);
const server = setupServer(
  http.post(`${API}/app/installations/:id/access_tokens`, () =>
    HttpResponse.json({ token: 'ghs_synthetic_test_token', expires_at: '2026-11-20T10:00:00Z' }, { status: 201 }),
  ),
  http.get(`${API}/users/:login`, ({ params }) => {
    const found = users.get(String(params['login']));
    return found
      ? HttpResponse.json({ login: params['login'], type: found.type })
      : HttpResponse.json({ message: 'Not Found' }, { status: 404 });
  }),
  http.get(`${API}/users/:login/repos`, ({ params }) =>
    HttpResponse.json(
      (users.get(String(params['login']))?.repos ?? []).map((name, i) => ({
        name,
        fork: false,
        archived: false,
        private: false,
        size: 120,
        pushed_at: new Date(Date.UTC(2026, 10, 10 - i, 9)).toISOString(),
      })),
    ),
  ),
);

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let evidence: EvidenceContract;
let assessment: AssessmentContract;
let demo: string;
let gulf: string;
let sae: string; // Senior AI Engineer, rubric approved
let privateKeyPem: string;
let competencyIds: string[];

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const count = async (workspaceId: string, query: ReturnType<typeof sql>) =>
  [...(await withWorkspace(app, workspaceId, (tx) => tx.execute<{ n: number }>(query)))][0]?.n;

/** A scored applicant of Senior AI Engineer: one checked item and one claim, assessed as the worker assesses. */
async function scoredApplicant(n: number) {
  const { personId } = await as(ALEX, demo, (ctx) =>
    receiveConfirmed(intake, ctx, {
      jobId: sae,
      person: {
        displayName: 'Maria Santos',
        identifiers: [{ type: 'cv_hash', value: String(n).padStart(64, '0') }],
        synthetic: true,
      },
      source: 'linkedin',
      fileIds: [randomUUID()],
    }),
  );
  for (const [i, provenance] of (['corroborated', 'claim'] as const).entries())
    await as(ALEX, demo, (ctx) =>
      evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: provenance === 'claim' ? 'cv' : 'repository',
          label: provenance === 'claim' ? 'CV, page 1' : 'eval-harness',
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: provenance === 'claim' ? null : NOW,
          checkMethod: provenance === 'claim' ? null : 'Commit history',
        },
        items: [
          {
            excerpt: provenance === 'claim' ? 'cut cost per request by 40%' : 'authored 30 of 35 commits',
            excerptSpan: null,
            provenance,
            strength: provenance === 'claim' ? 'claim' : 'strong',
            limit: 'Synthetic evidence for the listed-profile test.',
            competencies: [{ jobId: sae, competencyId: competencyIds[i] ?? '', level: 4 }],
          },
        ],
        synthetic: true,
      }),
    );
  await as(ALEX, demo, async (ctx) => {
    const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, demo, sae);
    if (!rubric) throw new Error('no approved rubric');
    await assessment.assessCandidate(ctx, {
      candidateId: personId,
      jobId: sae,
      rubric: { versionId: rubric.id, competencies: rubric.competencies },
      evidence: await evidence.listEvidenceForCandidate(ctx, personId, sae),
    });
  });
  return personId;
}

/** Stores a pending expansion as CV parsing does (AIV-P1-112); returns its id. */
async function listProfile(candidateId: string, login: string) {
  const id = randomUUID();
  await withWorkspace(app, demo, (tx) =>
    tx.execute(sql`insert into evidence.profile_expansion (workspace_id, id, candidate_id, login, synthetic, status)
      values (${demo}, ${id}, ${candidateId}, ${login}, true, 'pending')`),
  );
  return id;
}

/** Delivers GitHubProfileExpandRequested.v1 to the worker's handler, as Service Bus would. */
async function expand(candidateId: string, expansionId: string) {
  const github = { appId: '1000001', installationId: '2000002', privateKey: privateKeyPem, apiUrl: API };
  const scheduler = { schedule: async () => '1', cancel: async () => undefined };
  const consumer = createConsumer({
    db: app,
    queue: EVIDENCE_QUEUE,
    handlers: [createProfileExpansionHandler({ github, scheduler, now: () => NOW })],
    now: () => NOW,
  });
  const settled: string[] = [];
  await consumer.handle({
    body: {
      id: randomUUID(),
      type: GitHubProfileExpandRequestedV1.type,
      workspaceId: demo,
      occurredAt: NOW.toISOString(),
      payload: { candidateId, expansionId },
      correlationId: null,
    },
    deliveryCount: 1,
    complete: async () => void settled.push('complete'),
    abandon: async () => void settled.push('abandon'),
    deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
  } satisfies Delivery);
  expect(settled).toEqual(['complete']);
}

/** What the backed score, rank and assessment rest on: the ranking row, the evidence, the sources and the outbox. */
const standing = async (candidateId: string) => {
  const ranking = await as(ALEX, demo, (ctx) => assessment.listRanking(ctx, sae));
  const row = ranking.status === 'awaiting_rubric' ? null : ranking.rows.find((r) => r.candidateId === candidateId);
  return {
    row: row && { backedScore: row.backedScore, upperBound: row.upperBound, rank: row.rank },
    items: (await as(ALEX, demo, (ctx) => evidence.listEvidenceForCandidate(ctx, candidateId, sae))).map((i) => i.id),
    sources: await count(demo, sql`select count(*)::int as n from evidence.source where candidate_id = ${candidateId}`),
    results: await count(
      demo,
      sql`select count(*)::int as n from assessment.result where candidate_id = ${candidateId}`,
    ),
    outbox: await count(demo, sql`select count(*)::int as n from evidence.outbox`),
  };
};

const listed = (userId: string, workspaceId: string, candidateId: string) =>
  as(userId, workspaceId, (ctx) => evidence.listListedProfiles(ctx, candidateId, sae));

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 4 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  const applied = createCandidateJobResolver(jobs);
  intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit, () => NOW);
  evidence = createEvidence(workspaces, audit, () => NOW, applied);
  assessment = createAssessment(
    workspaces,
    audit,
    jobs,
    () => NOW,
    applied,
    createApplicationReads().candidatesForJob,
    {
      ai: createAiClient({ provider: fakeProvider(), budget: memoryTokenBudget() }),
      approvedRubric: createApprovedRubricReads().approvedRubric,
      evidence: (ctx, candidateId, jobId) => evidence.listEvidenceForCandidate(ctx, candidateId, jobId),
      identifiersOf: async () => ({ names: ['Maria Santos'], emails: [], phones: [] }),
    },
  );
  privateKeyPem = generateKeyPairSync('rsa', { modulusLength: 2048 })
    .privateKey.export({ type: 'pkcs8', format: 'pem' })
    .toString();

  const newWorkspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  demo = await newWorkspace('Demo hiring team', ALEX);
  gulf = await newWorkspace('Gulf Talent Partners', OMAR);
  const addMember = (userId: string, role: Role) =>
    withWorkspace(app, demo, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${userId}, ${role}, 'active')`,
      ),
    );
  await addMember(CAMILLE, 'hiring_owner');
  const newJob = (title: string, hiringOwnerUserId: string | null) =>
    as(
      ALEX,
      demo,
      async (ctx) =>
        (
          await jobs.createJob(ctx, {
            title,
            jobType: 'ai_llm_engineering',
            hiringOwnerUserId,
            description: `${title}, synthetic demo job.`,
            synthetic: true,
          })
        ).id,
    );
  sae = await newJob('Senior AI Engineer', null);
  await newJob('Senior Product Manager, Payments', CAMILLE);
  const competencies: Competency[] = [
    ['LLM systems in production', 50],
    ['Cost and reliability', 50],
  ].map(([name, weightPercent]) => ({
    name: String(name),
    evidenceExpected: 'A repository, a document or a reference',
    weightPercent: Number(weightPercent),
    levelNeeded: 3,
    type: 'mandatory',
    origin: 'from_description',
  }));
  const version = await as(ALEX, demo, (ctx) =>
    jobs.saveRubric(ctx, sae, { successStatement: 'Ships reliable work.', competencies }),
  );
  await as(ALEX, demo, (ctx) => jobs.submitRubric(ctx, version.id));
  await as(ALEX, demo, (ctx) => jobs.approveRubric(ctx, version.id));
  const rubric = await withWorkspace(app, demo, (tx) => createApprovedRubricReads().approvedRubric(tx, demo, sae));
  if (!rubric) throw new Error('The Senior AI Engineer rubric was not approved.');
  competencyIds = rubric.competencies.map((c) => c.id);
  // Only once Testcontainers is up: msw patches Node's HTTP stack, which its Docker API calls go through.
  server.listen({ onUnhandledFrame: failUnmocked(API) });
}, 180_000);

afterAll(async () => {
  server.close();
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Feature: A GitHub profile listed on a CV stays visible when it cannot be read', () => {
  describe('Scenario Outline: An unreadable profile appears as a claim, and counts zero in ranking', () => {
    it.each([
      ['GitHub has no such user', NO_SUCH_USER, 1],
      ['the login is an organisation, not a user', ORGANISATION, 2],
    ])('%s', async (_reason, login, n) => {
      const maria = await scoredApplicant(n);
      const expansionId = await listProfile(maria, login);
      const before = await standing(maria);
      expect(before.row).not.toBeNull();
      const spies = [vi.spyOn(log, 'info'), vi.spyOn(log, 'warn'), vi.spyOn(log, 'error')];
      await expand(maria, expansionId);
      const logged = JSON.stringify(spies.flatMap((spy) => spy.mock.calls));
      for (const spy of spies) spy.mockRestore();

      expect(await listed(ALEX, demo, maria)).toEqual([{ id: expansionId, login, status: 'not_expandable' }]);
      // SAFETY: mutation check: queued a repository read in expandProfile's not_expandable branch, so the claim became a source -> both rows failed (sources and outbox grew)
      // The claim is never a source and sends nothing to assessment: score, rank, evidence and outbox are as before.
      expect(await standing(maria)).toEqual(before);
      // The login never leaves the row: no log line and no outbox payload holds it.
      expect(logged).not.toContain(login);
      const payloads = await withWorkspace(app, demo, (tx) =>
        tx.execute<{ payload: object }>(sql`select payload from evidence.outbox`),
      );
      expect(JSON.stringify([...payloads])).not.toContain(login);
    });
  });

  it('Scenario: A readable profile shows no listed-profile claim', async () => {
    const maria = await scoredApplicant(3);
    await expand(maria, await listProfile(maria, READABLE));
    const reads = await withWorkspace(app, demo, (tx) =>
      tx.execute<{ via: string }>(sql`select via from evidence.repository_read where candidate_id = ${maria}`),
    );
    expect([...reads].map((r) => r.via)).toEqual(['cv_profile', 'cv_profile']);
    expect(await listed(ALEX, demo, maria)).toEqual([]);
  });

  // AIV-P1-256: a profile not read yet is listed as pending, so a read that never ran is not silent.
  it('Scenario: Pending: the profile is listed as not read yet, and no error', async () => {
    const maria = await scoredApplicant(4);
    const login = 'maria-pending-credalent-example';
    const expansionId = await listProfile(maria, login);
    expect(await listed(ALEX, demo, maria)).toEqual([{ id: expansionId, login, status: 'pending' }]);
  });

  describe('who may read the claim', () => {
    let maria: string;
    beforeAll(async () => {
      maria = await scoredApplicant(5);
      await expand(maria, await listProfile(maria, NO_SUCH_USER));
    });

    // SAFETY: mutation check: dropped the workspace filter from listForCandidate and ran `ALTER POLICY profile_expansion_tenant_isolation ON evidence.profile_expansion USING (true)` -> this test failed (workspace B read the claim)
    it('Scenario: Another workspace cannot see the claim, through the contract or with no repository filter', async () => {
      expect(await listed(OMAR, gulf, maria)).toEqual([]);
      const rows = await withWorkspace(app, gulf, (tx) =>
        tx.execute(sql`select login from evidence.profile_expansion where status = 'not_expandable'`),
      );
      expect([...rows]).toEqual([]);
    });

    // SAFETY: mutation check: removed the authorize call from listListedProfiles -> this test failed (the claim came back)
    it('Scenario: A hiring owner not granted the job is refused, and no claim is returned', async () => {
      await expect(listed(CAMILLE, demo, maria)).rejects.toBeInstanceOf(ForbiddenError);
      expect(await listed(ALEX, demo, maria)).toHaveLength(1);
    });
  });
});
