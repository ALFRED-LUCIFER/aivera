import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import {
  createAiClient,
  fakeProvider,
  memoryTokenBudget,
  SUMMARISE_MEMBER_VERSION,
  type AiClient,
} from '@credalent/ai';
import type { AssessmentContract, RubricInput } from '@credalent/assessment';
import { createAssessment, readAssessmentAsSystem } from '@credalent/assessment/composition';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace, readPersonAsSystem } from '@credalent/candidates/composition';
import { createDb, DbQueryError, withWorkspace, type Db, type Envelope } from '@credalent/db';
import { createConsumer, type Delivery } from '@credalent/db/consumer';
import type { DecisionsContract } from '@credalent/decisions';
import { createDecisions, createPackSummaryHandlers, PACK_SUMMARY_QUEUE } from '@credalent/decisions/composition';
import type { EvidenceContract } from '@credalent/evidence';
import { createEvidence, readEvidenceForJobAsSystem } from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// AIV-P2-009 acceptance scenarios against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005).
// Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin, creator of W1
const ZAID = '0190d4a2-0000-7000-8000-000000002a1d'; // recruiter, not an admin
const HASSAN = '0190d4a2-0000-7000-8000-0000000a55a0'; // hiring owner named on Senior AI Engineer
const FAISAL = '0190d4a2-0000-7000-8000-0000000fa15a'; // hiring owner named on Staff Backend Engineer only
const LINA = '0190d4a2-0000-7000-8000-0000000011aa'; // interviewer granted Senior AI Engineer
const OMAR = '0190d4a2-0000-7000-8000-00000000a6e0'; // admin, creator of W2
const CAMILLE = '0190d4a2-0000-7000-8000-0000000ca111'; // hiring owner named on W2's job
const NOW = new Date('2026-11-17T08:00:00.000Z'); // 17 Nov 2026, the day the pack is prepared
const SHORTLIST = 'Round 2 shortlist: Senior AI Engineer';
const WHY = 'Strong on the two heaviest competencies.';

type JobSetup = { jobId: string; rubric: RubricInput };
/** [competency index, level, proven (strong, corroborated) or a claim]. */
type Shown = [number, number, 'proven' | 'claim'];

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
let w1: string;
let w2: string;
/** Senior AI Engineer in W1 on approved rubric version 2, owned by Hassan. */
let seniorAi: JobSetup;
let sara: string;
let arjun: string;
let huda: string;
/** Sara's stored assessment when the pack was prepared: 87, up to 100. */
let saraAt87: string;
let shortlist: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: 'A repository, a document or a reference',
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});

/** A job with each of `versions` saved, sent and approved in turn; returns the last as the assessment's rubric input. */
async function approvedJob(
  workspaceId: string,
  creator: string,
  title: string,
  hiringOwnerUserId: string | null,
  versions: Competency[][],
): Promise<JobSetup> {
  const { id: jobId } = await as(creator, workspaceId, (ctx) =>
    jobs.createJob(ctx, {
      title,
      jobType: 'ai_llm_engineering',
      description: `${title}, synthetic.`,
      synthetic: true,
      hiringOwnerUserId,
    }),
  );
  for (const competencies of versions) {
    const saved = await as(creator, workspaceId, (ctx) =>
      jobs.saveRubric(ctx, jobId, { successStatement: 'Ships reliable AI features.', competencies }),
    );
    const sent = await as(creator, workspaceId, (ctx) => jobs.submitRubric(ctx, saved.id));
    await as(creator, workspaceId, (ctx) => jobs.approveRubric(ctx, sent.id, sent.revision));
  }
  const approved = await withWorkspace(app, workspaceId, (tx) =>
    createApprovedRubricReads().approvedRubric(tx, workspaceId, jobId),
  );
  if (!approved) throw new Error(`${title} has no approved rubric`);
  return { jobId, rubric: { versionId: approved.id, competencies: approved.competencies } };
}

const apply = async (workspaceId: string, creator: string, jobId: string, name: string) =>
  (
    await as(creator, workspaceId, (ctx) =>
      intake.receiveApplication(ctx, {
        jobId,
        person: {
          displayName: name,
          identifiers: [{ type: 'email', value: `${name.toLowerCase().replaceAll(' ', '.')}@example.com` }],
          synthetic: true,
        },
        source: 'careers_page',
      }),
    )
  ).personId;

/** Records one source showing `shown` for the candidate, then assesses them on the job's approved rubric. */
const assess = (workspaceId: string, creator: string, job: JobSetup, candidateId: string, shown: Shown[]) =>
  as(creator, workspaceId, async (ctx) => {
    await evidence.recordEvidence(ctx, {
      candidateId,
      source: {
        kind: 'document',
        label: `Write-up ${crypto.randomUUID()}`,
        url: null,
        blobFileId: null,
        capturedAt: NOW,
        checkedAt: NOW,
        checkMethod: 'Reference call',
      },
      items: shown.map(([index, level, kind]) => ({
        excerpt: `Synthetic work sample ${crypto.randomUUID()}`,
        excerptSpan: null,
        provenance: kind === 'proven' ? 'corroborated' : 'claim',
        strength: kind === 'proven' ? 'strong' : 'supporting',
        limit: 'Synthetic.',
        competencies: [{ jobId: job.jobId, competencyId: job.rubric.competencies[index]?.id ?? '', level }],
      })),
      synthetic: true,
    });
    return assessment.assessCandidate(ctx, {
      candidateId,
      jobId: job.jobId,
      rubric: job.rubric,
      evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, job.jobId),
    });
  });

const count = async (table: string) =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(table)}`))[0]?.n);

/** Row counts of everything that could reach a candidate or another module: notifications.* and every other outbox. */
async function sideEffects() {
  const tables = await admin.execute<{ name: string }>(sql`
    select schemaname || '.' || tablename as name from pg_tables
    where schemaname = 'notifications' or (tablename = 'outbox' and schemaname <> 'decisions') order by 1`);
  const counts: Record<string, number> = {};
  for (const { name } of tables) counts[name] = await count(name);
  return counts;
}

const stored = () =>
  Promise.all(['decisions.pack', 'decisions.pack_member', 'decisions.decision', 'decisions.outbox'].map(count));

const decisionAudits = async (candidateId: string) =>
  (await audit.listFor(w1, { type: 'candidate', id: candidateId })).filter((e) => e.action === 'decision.recorded');

const packAudits = async (packId: string) => audit.listFor(w1, { type: 'pack', id: packId });
const memberAudits = async (packId: string, candidateId: string) =>
  (await audit.listFor(w1, { type: 'candidate', id: candidateId })).filter(
    (e) => e.action === 'pack.member_added' && e.after?.packId === packId,
  );

const advance = (packId: string, candidateIds: string[]) => ({
  packId,
  decisions: candidateIds.map((candidateId) => ({ candidateId, decision: 'advance' as const, note: WHY })),
});

/** Runs raw SQL in W1 as the app role, past the module, to reach the database's own checks; resolves to its error code. */
const rawInW1 = (query: ReturnType<typeof sql>) =>
  withWorkspace(app, w1, (tx) => tx.execute(query)).then(
    () => 'ok',
    (error: unknown) => (error instanceof DbQueryError ? error.code : String(error)),
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  // The audit's clock is the same as the module's, so an entry's time is the member's `added_at` (AIV-P1-139).
  audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  intake = createIntake(
    workspaces,
    createCandidates(workspaces, () => NOW),
    jobs,
    displayNamesInWorkspace,
    audit,
    () => NOW,
  );
  evidence = createEvidence(workspaces, audit, () => NOW);
  assessment = createAssessment(workspaces, audit, jobs, () => NOW);
  decisions = createDecisions(workspaces, jobs, assessment, audit, () => NOW);
  const newWorkspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  w1 = await newWorkspace('Demo Hiring Co', ALEX);
  w2 = await newWorkspace('Gulf Talent Partners', OMAR);
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values
        (${w1}, ${ZAID}, 'recruiter', 'active'), (${w1}, ${HASSAN}, 'hiring_owner', 'active'),
        (${w1}, ${FAISAL}, 'hiring_owner', 'active'), (${w1}, ${LINA}, 'interviewer', 'active')`,
    ),
  );

  // Background: "Senior AI Engineer" on approved rubric version 2, owned by Hassan, with three assessed applicants.
  seniorAi = await approvedJob(w1, ALEX, 'Senior AI Engineer', HASSAN, [
    [competency('Prompt engineering', 50), competency('Cost and reliability', 50)],
    [
      competency('LLM systems in production', 40),
      competency('Retrieval and evaluation', 40),
      competency('Arabic and bilingual NLP', 20),
    ],
  ]);
  await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, jobId: seniorAi.jobId }));
  sara = await apply(w1, ALEX, seniorAi.jobId, 'Sara Al Qahtani');
  arjun = await apply(w1, ALEX, seniorAi.jobId, 'Arjun Menon');
  huda = await apply(w1, ALEX, seniorAi.jobId, 'Huda Al Mansoori');
  // Given Sara Al Qahtani's backed score is 87 "up to 100" (every competency needs level 3, AIV-P1-271): 40 + 40 in
  // full and a third of 20 proven, and a claim that would meet the rest.
  const first = await assess(w1, ALEX, seniorAi, sara, [
    [0, 5, 'proven'],
    [1, 3, 'proven'],
    [2, 1, 'proven'],
    [2, 5, 'claim'],
  ]);
  expect([first.backedScore, first.upperBound]).toEqual([87, 100]);
  saraAt87 = first.id;
  // Arjun Menon 80 up to 100; Huda Al Mansoori 87 up to 100.
  await assess(w1, ALEX, seniorAi, arjun, [
    [0, 4, 'proven'],
    [1, 4, 'proven'],
    [2, 3, 'claim'],
  ]);
  await assess(w1, ALEX, seniorAi, huda, [
    [0, 4, 'proven'],
    [1, 3, 'proven'],
    [2, 1, 'proven'],
    [2, 5, 'claim'],
  ]);
}, 180_000);

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Migrations', () => {
  it('decisions tables are owned by aivera_migrator with row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tablename as name, t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'decisions' order by name`);
    expect([...tables]).toEqual(
      [
        'client_response',
        'decision',
        'hire',
        'inbox',
        'member_facts',
        'member_summary',
        'outbox',
        'pack',
        'pack_member',
        'pack_note',
        'pack_share',
      ].map((name) => ({
        name,
        owner: 'aivera_migrator',
        rls: true,
        forced: true,
      })),
    );
  });

  it('applying the migrations again is a no-op', async () => {
    const applied = await count('migrations.decisions');
    expect(applied).toBe(18);
    execFileSync(process.execPath, [dbCli, 'migrate'], {
      env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
    });
    expect(await count('migrations.decisions')).toBe(applied);
  });
});

describe('Scenario: Create a pack with a snapshot', () => {
  // SAFETY: mutation check: removed publishPackReady from createPack -> this test failed (no PackReady.v1)
  it('a recruiter creates a pack for "Senior AI Engineer" with Sara, Arjun and Huda: rubric version 2 and each snapshot', async () => {
    ({ packId: shortlist } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: SHORTLIST,
        members: [{ candidateId: sara }, { candidateId: arjun }, { candidateId: huda }],
      }),
    ));
    const pack = await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist));
    expect(pack).toMatchObject({
      jobId: seniorAi.jobId,
      rubricVersionId: seniorAi.rubric.versionId,
      name: SHORTLIST,
      preparedBy: ZAID,
      preparedAt: NOW,
      status: 'ready',
      decisions: [],
    });
    expect((await as(ZAID, w1, (ctx) => jobs.getApprovedRubric(ctx, seniorAi.jobId)))?.version).toBe(2);
    expect(pack?.members.map((m) => [m.candidateId, m.backedScore, m.upperBound])).toEqual([
      [sara, 87, 100],
      [arjun, 80, 100],
      [huda, 87, 100],
    ]);
    expect(pack?.members[0]?.assessmentId).toBe(saraAt87);
    const events = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ type: string; payload: unknown }>(
        sql`select type, payload from decisions.outbox where payload->>'packId' = ${shortlist}`,
      ),
    );
    expect([...events]).toEqual([{ type: 'PackReady.v1', payload: { packId: shortlist, jobId: seniorAi.jobId } }]);
  });

  it("a later change to Sara's score does not change the snapshot in the pack", async () => {
    // Her Arabic work is confirmed: the claim becomes proven, 100 backed.
    const later = await assess(w1, ALEX, seniorAi, sara, [[2, 5, 'proven']]);
    expect([later.backedScore, later.id === saraAt87]).toEqual([100, false]);
    const [snapshot] = (await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.members ?? [];
    expect(snapshot).toMatchObject({ candidateId: sara, assessmentId: saraAt87, backedScore: 87, upperBound: 100 });
  });

  // SAFETY: mutation check: GRANT UPDATE ON decisions.pack_member TO aivera_app -> this test failed ('ok', snapshot rewritten)
  it('the database refuses the app role any rewrite of a snapshot', async () => {
    expect(await rawInW1(sql`update decisions.pack_member set backed_score = 84 where pack_id = ${shortlist}`)).toBe(
      '42501',
    );
  });

  // SAFETY: mutation check: GRANT DELETE ON decisions.pack_member TO aivera_app -> this test failed ('ok', members deleted)
  it('the database refuses the app role the removal of a pack member', async () => {
    expect(await rawInW1(sql`delete from decisions.pack_member where pack_id = ${shortlist}`)).toBe('42501');
  });

  // SAFETY: mutation check: GRANT UPDATE ON decisions.pack TO aivera_app -> this test failed ('ok' twice, pack moved)
  it('the database refuses the app role a move of a pack to another job or rubric version', async () => {
    expect(await rawInW1(sql`update decisions.pack set job_id = gen_random_uuid() where id = ${shortlist}`)).toBe(
      '42501',
    );
    expect(
      await rawInW1(sql`update decisions.pack set rubric_version_id = gen_random_uuid() where id = ${shortlist}`),
    ).toBe('42501');
  });

  it('a candidate with no assessment on the approved rubric, or no approved rubric, is refused and nothing is stored', async () => {
    const before = await stored();
    const daniel = await apply(w1, ALEX, seniorAi.jobId, 'Daniel Novak');
    await expect(
      as(ZAID, w1, (ctx) =>
        decisions.createPack(ctx, {
          reason: 'Shortlist for the hiring decision',
          jobId: seniorAi.jobId,
          name: SHORTLIST,
          members: [{ candidateId: daniel }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'candidate_not_assessed' });
    const { id: designer } = await as(ALEX, w1, (ctx) =>
      jobs.createJob(ctx, {
        title: 'Senior Product Designer',
        jobType: 'ai_llm_engineering',
        description: 'Synthetic.',
        synthetic: true,
      }),
    );
    await expect(
      as(ZAID, w1, (ctx) =>
        decisions.createPack(ctx, {
          reason: 'Shortlist for the hiring decision',
          jobId: designer,
          name: SHORTLIST,
          members: [{ candidateId: sara }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'rubric_not_approved' });
    expect(await stored()).toEqual(before);
  });

  it('the database refuses an unknown status, a score above its upper bound and a member of no pack', async () => {
    expect(
      await rawInW1(sql`insert into decisions.pack (id, workspace_id, job_id, rubric_version_id, name, prepared_by,
        prepared_at, status) values (gen_random_uuid(), ${w1}, gen_random_uuid(), gen_random_uuid(), 'Synthetic',
        ${ZAID}, now(), 'shared')`),
    ).toBe('23514');
    for (const [packId, backed, code] of [
      [shortlist, 90, '23514'],
      [crypto.randomUUID(), 68, '23503'],
    ] as const)
      expect(
        await rawInW1(sql`insert into decisions.pack_member (workspace_id, pack_id, candidate_id, assessment_id,
          backed_score, upper_bound, position) values (${w1}, ${packId}, gen_random_uuid(), gen_random_uuid(),
          ${backed}, 84, 7)`),
      ).toBe(code);
  });
});

describe('Scenario: The server refuses anyone else (AIV-P1-217)', () => {
  // SAFETY: mutation check: re-added hiring_owner to decision.record -> this test failed (Hassan's decisions stored)
  it("the job's named hiring owner or an interviewer calls recordDecisions: 403 and nothing is stored", async () => {
    const before = [await stored(), (await decisionAudits(sara)).length];
    const all = advance(shortlist, [sara, arjun, huda]);
    await expect(as(HASSAN, w1, (ctx) => decisions.recordDecisions(ctx, all))).rejects.toThrow(ForbiddenError);
    await expect(as(LINA, w1, (ctx) => decisions.recordDecisions(ctx, all))).rejects.toThrow(ForbiddenError);
    // Job scope: a hiring owner who owns another job finds no pack.
    await expect(as(FAISAL, w1, (ctx) => decisions.recordDecisions(ctx, all))).rejects.toMatchObject({
      code: 'pack_not_found',
    });
    expect([await stored(), (await decisionAudits(sara)).length]).toEqual(before);
    expect((await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.status).toBe('ready');
  });
});

describe('Scenario: A candidate appears once', () => {
  it('Sara is added to the same pack twice: the second add is ignored and her snapshot stays', async () => {
    expect(
      await as(ZAID, w1, (ctx) =>
        decisions.addMembers(ctx, shortlist, [{ candidateId: sara }], 'Shortlist for the hiring decision'),
      ),
    ).toEqual({
      added: 0,
    });
    const members = (await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.members ?? [];
    expect(members.map((m) => m.candidateId)).toEqual([sara, arjun, huda]);
    // Her latest assessment is 100 by now; the add did not retake the snapshot.
    expect(members[0]).toMatchObject({ assessmentId: saraAt87, backedScore: 87 });
  });

  // SAFETY: mutation check: ALTER TABLE decisions.pack_member DROP CONSTRAINT pack_member_pkey CASCADE -> this test failed ('ok', Sara twice)
  it('the database refuses a second row for Sara in the pack', async () => {
    expect(
      await rawInW1(sql`insert into decisions.pack_member (workspace_id, pack_id, candidate_id, assessment_id,
        backed_score, upper_bound, position) values (${w1}, ${shortlist}, ${sara}, gen_random_uuid(), 84, 84, 9)`),
    ).toBe('23505');
  });
});

describe('Scenario: Record decisions emits one event', () => {
  let effectsBefore: Awaited<ReturnType<typeof sideEffects>>;

  beforeAll(async () => {
    effectsBefore = await sideEffects();
    await as(ZAID, w1, (ctx) => decisions.recordDecisions(ctx, advance(shortlist, [sara, arjun, huda])));
  });

  // SAFETY: mutation check: removed the auditDecision loop from recordDecisions -> this test failed (no decision.recorded entry)
  it('the recruiter records "advance" for all three: three decisions with the recruiter and time, each audited', async () => {
    const pack = await as(HASSAN, w1, (ctx) => decisions.getPack(ctx, shortlist));
    expect(pack?.status).toBe('decided');
    expect(pack?.decisions).toHaveLength(3);
    expect(new Set(pack?.decisions.map((d) => d.candidateId))).toEqual(new Set([sara, arjun, huda]));
    for (const d of pack?.decisions ?? [])
      expect(d).toMatchObject({ decision: 'advance', decidedBy: ZAID, decidedAt: NOW, note: WHY });
    for (const candidateId of [sara, arjun, huda])
      expect(await decisionAudits(candidateId)).toEqual([
        expect.objectContaining({
          actor: { type: 'user', id: ZAID },
          note: WHY,
          after: { packId: shortlist, jobId: seniorAi.jobId, decision: 'advance' },
        }),
      ]);
  });

  // SAFETY: mutation check: removed publishDecisionsRecorded from recordDecisions -> this test failed (no DecisionsRecorded.v1)
  it('one "DecisionsRecorded" event is written to the outbox', async () => {
    const events = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ payload: unknown }>(
        sql`select payload from decisions.outbox where type = 'DecisionsRecorded.v1' and payload->>'packId' = ${shortlist}`,
      ),
    );
    expect([...events]).toEqual([{ payload: { packId: shortlist, jobId: seniorAi.jobId } }]);
  });

  it('no notification to any candidate is enqueued: notifications.* and every other outbox are unchanged', async () => {
    expect(Object.keys(effectsBefore)).toEqual(expect.arrayContaining(['notifications.outbox', 'intake.outbox']));
    expect(await sideEffects()).toEqual(effectsBefore);
  });

  it('decisions are recorded once: a second record and a late member are refused', async () => {
    const before = await stored();
    await expect(
      as(ZAID, w1, (ctx) => decisions.recordDecisions(ctx, advance(shortlist, [sara, arjun, huda]))),
    ).rejects.toMatchObject({ code: 'pack_decided' });
    await expect(
      as(ZAID, w1, (ctx) =>
        decisions.addMembers(
          ctx,
          shortlist,
          [{ candidateId: crypto.randomUUID() }],
          'Shortlist for the hiring decision',
        ),
      ),
    ).rejects.toMatchObject({ code: 'pack_decided' });
    expect(await stored()).toEqual(before);
  });

  // SAFETY: mutation check: GRANT UPDATE, DELETE ON decisions.decision TO aivera_app -> this test failed ('ok' twice)
  it('the database keeps a recorded decision: the app role can neither change nor delete it, nor decide on a non-member', async () => {
    expect(await rawInW1(sql`update decisions.decision set decision = 'hold' where pack_id = ${shortlist}`)).toBe(
      '42501',
    );
    expect(await rawInW1(sql`delete from decisions.decision where pack_id = ${shortlist}`)).toBe('42501');
    expect(
      await rawInW1(sql`insert into decisions.decision (workspace_id, pack_id, candidate_id, decision, decided_by,
        decided_at, note) values (${w1}, ${shortlist}, gen_random_uuid(), 'advance', ${HASSAN}, now(), 'Synthetic')`),
    ).toBe('23503');
  });

  it('a rolled-back record writes no decision, event or audit entry (same transaction), and every member needs one', async () => {
    const { packId } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Round 3',
        members: [{ candidateId: arjun }],
      }),
    );
    const before = [await stored(), (await decisionAudits(arjun)).length];
    await expect(
      as(ZAID, w1, async (ctx) => {
        await decisions.recordDecisions(ctx, advance(packId, [arjun]));
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    await expect(
      as(ZAID, w1, (ctx) => decisions.recordDecisions(ctx, advance(packId, [arjun, sara]))),
    ).rejects.toMatchObject({ code: 'decisions_incomplete' });
    expect([await stored(), (await decisionAudits(arjun)).length]).toEqual(before);
  });
});

describe('Job scope: hiring owners and interviewers reach only granted jobs', () => {
  // The jobs module's job-scope row-level security hides an ungranted job, so its packs read as absent (not a 403).
  // SAFETY: mutation check: made visible() keep a pack whose job is hidden from the context -> this test failed (Faisal's read of the Senior AI Engineer pack was no longer null)
  it('a hiring owner reads the pack of the job they own and none of another job; an interviewer reads no pack', async () => {
    const backend = await approvedJob(w1, ALEX, 'Staff Backend Engineer', FAISAL, [
      [competency('Distributed systems', 100)],
    ]);
    const rana = await apply(w1, ALEX, backend.jobId, 'Rana Khoury');
    await assess(w1, ALEX, backend, rana, [[0, 4, 'proven']]);
    const { packId: other } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: backend.jobId,
        name: 'Shortlist',
        members: [{ candidateId: rana }],
      }),
    );
    expect((await as(FAISAL, w1, (ctx) => decisions.getPack(ctx, other)))?.id).toBe(other);
    expect(await as(FAISAL, w1, (ctx) => decisions.getPack(ctx, shortlist))).toBeNull();
    expect(await as(HASSAN, w1, (ctx) => decisions.getPack(ctx, other))).toBeNull();
    await expect(as(LINA, w1, (ctx) => decisions.getPack(ctx, shortlist))).rejects.toThrow(ForbiddenError);
    // Neither may prepare a pack, on their own job or any other.
    for (const [userId, jobId] of [
      [FAISAL, backend.jobId],
      [HASSAN, seniorAi.jobId],
      [LINA, seniorAi.jobId],
    ] as const)
      await expect(
        as(userId, w1, (ctx) =>
          decisions.createPack(ctx, {
            reason: 'Shortlist for the hiring decision',
            jobId,
            name: 'Shortlist',
            members: [{ candidateId: rana }],
          }),
        ),
      ).rejects.toThrow(ForbiddenError);
    await expect(
      as(FAISAL, w1, (ctx) =>
        decisions.addMembers(ctx, other, [{ candidateId: rana }], 'Shortlist for the hiring decision'),
      ),
    ).rejects.toThrow(ForbiddenError);
    // The recruiter decides on its pack; its hiring owner reviews (AIV-P1-217).
    await expect(as(FAISAL, w1, (ctx) => decisions.recordDecisions(ctx, advance(other, [rana])))).rejects.toThrow(
      ForbiddenError,
    );
    await as(ZAID, w1, (ctx) => decisions.recordDecisions(ctx, advance(other, [rana])));
    expect((await as(ZAID, w1, (ctx) => decisions.getPack(ctx, other)))?.status).toBe('decided');
  });
});

// AIV-P1-175: the reads of the shortlist preview's top (loadPackPreview in apps/web, unit-tested there; a test package
// may not import the app, so its steps are repeated here): the job's counts and each member's levels, only from the
// assessment they joined with, and only for a reader the job is granted to.
describe("AIV-P1-175: the preview's counts and levels", () => {
  // SAFETY: mutation check: countAssessed skipped a job hidden from the reader instead of refusing it -> this test failed (Faisal got a count)
  it("Hassan reads his job's counts and each member's levels, Sara's replaced since she joined; Faisal is refused", async () => {
    // Wired as the app's composition root wires them (apps/web/src/server): a job-scoped reader's candidates resolve.
    const resolver = createCandidateJobResolver(jobs);
    const cvReads = createEvidence(workspaces, audit, () => NOW, resolver);
    const reads = createAssessment(workspaces, audit, jobs, () => NOW, resolver);
    const read = await as(HASSAN, w1, async (ctx) => {
      const pack = await decisions.getPack(ctx, shortlist);
      const members = [];
      for (const m of pack?.members ?? []) {
        const latest = await reads.getLatestAssessment(ctx, m.candidateId, seniorAi.jobId);
        members.push([m.candidateId, latest?.id === m.assessmentId, latest?.jobId]);
      }
      return {
        members,
        assessed: await reads.countAssessed(ctx, [seniorAi.jobId]),
        cvs: (await cvReads.listCvStatuses(ctx, seniorAi.jobId, [sara, arjun, huda])).map((c) => c.cv),
      };
    });
    // Sara was assessed again after she joined: her column reads "Not yet available".
    expect(read.members).toEqual([
      [sara, false, seniorAi.jobId],
      [arjun, true, seniorAi.jobId],
      [huda, true, seniorAi.jobId],
    ]);
    expect(read.assessed).toEqual({ [seniorAi.jobId]: 3 });
    // No CV was uploaded in this fixture: none is read.
    expect(read.cvs).toEqual([null, null, null]);
    await as(FAISAL, w1, async (ctx) => {
      expect(await decisions.getPack(ctx, shortlist)).toBeNull();
      await expect(reads.countAssessed(ctx, [seniorAi.jobId])).rejects.toThrow(ForbiddenError);
      await expect(reads.getLatestAssessment(ctx, sara, seniorAi.jobId)).rejects.toThrow(ForbiddenError);
      await expect(cvReads.listCvStatuses(ctx, seniorAi.jobId, [sara])).rejects.toThrow(ForbiddenError);
    });
  });
});

// AIV-P1-176: the preview's "Questions worth asking", as loadPackPreview reads them: each pack member's stored set for
// their latest snapshot on this job, read only (no model, nothing written), for a reader granted the job. RLS on
// assessment.suggested_questions with the filter removed is proven in assessment.test.ts.
const unused = async (): Promise<never> => {
  throw new Error('The preview asks no model and reads no mapping change.');
};
describe("AIV-P1-176: the preview's questions", () => {
  // SAFETY: mutation check: getSuggestedQuestions skipped its candidate.view check -> this test failed (Faisal got a set)
  it("Hassan reads each member's stored questions for this job; Faisal, not granted it, is refused", async () => {
    const resolver = createCandidateJobResolver(jobs);
    const reads = createAssessment(workspaces, audit, jobs, () => NOW, resolver, undefined, undefined, undefined, {
      ai: { generateStructured: unused },
      approvedRubric: createApprovedRubricReads().approvedRubric,
      evidence: unused,
      identifiersOf: unused,
      changes: unused,
      jobOf: unused,
    });
    const read = await as(HASSAN, w1, async (ctx) => {
      const pack = await decisions.getPack(ctx, shortlist);
      const shown = [];
      for (const m of pack?.members ?? []) {
        const questions = await reads.getSuggestedQuestions(ctx, m.candidateId, seniorAi.jobId);
        const latest = await reads.getLatestAssessment(ctx, m.candidateId, seniorAi.jobId);
        shown.push([m.candidateId, questions?.status, questions?.resultId === latest?.id]);
      }
      return shown;
    });
    // None asked for yet in this fixture; each is the member's latest snapshot on this job.
    expect(read.map(([candidateId]) => candidateId)).toEqual([sara, arjun, huda]);
    for (const [, status, latest] of read) {
      expect(['not_suggested', 'no_gaps']).toContain(status);
      expect(latest).toBe(true);
    }
    await as(FAISAL, w1, async (ctx) => {
      await expect(reads.getSuggestedQuestions(ctx, sara, seniorAi.jobId)).rejects.toThrow(ForbiddenError);
    });
  });
});

describe('Scenario: Workspace isolation', () => {
  let w2Pack: string;
  let w2Job: JobSetup;
  let karim: string;

  beforeAll(async () => {
    await withWorkspace(app, w2, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w2}, ${CAMILLE}, 'hiring_owner', 'active')`,
      ),
    );
    w2Job = await approvedJob(w2, OMAR, 'Senior AI Engineer', CAMILLE, [[competency('Retrieval and evaluation', 100)]]);
    karim = await apply(w2, OMAR, w2Job.jobId, 'Karim Nasser');
    await assess(w2, OMAR, w2Job, karim, [[0, 3, 'proven']]);
    ({ packId: w2Pack } = await as(OMAR, w2, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: w2Job.jobId,
        name: SHORTLIST,
        members: [{ candidateId: karim }],
      }),
    ));
    await as(OMAR, w2, (ctx) => decisions.recordDecisions(ctx, advance(w2Pack, [karim])));
  });

  it('members of W1 cannot read, extend or decide the W2 pack, nor build one on a W2 job', async () => {
    const before = await stored();
    expect(await as(ALEX, w1, (ctx) => decisions.getPack(ctx, w2Pack))).toBeNull();
    await expect(
      as(ALEX, w1, (ctx) =>
        decisions.addMembers(ctx, w2Pack, [{ candidateId: sara }], 'Shortlist for the hiring decision'),
      ),
    ).rejects.toMatchObject({ code: 'pack_not_found' });
    await expect(as(ZAID, w1, (ctx) => decisions.recordDecisions(ctx, advance(w2Pack, [karim])))).rejects.toMatchObject(
      { code: 'pack_not_found' },
    );
    await expect(
      as(ALEX, w1, (ctx) =>
        decisions.createPack(ctx, {
          reason: 'Shortlist for the hiring decision',
          jobId: w2Job.jobId,
          name: SHORTLIST,
          members: [{ candidateId: karim }],
        }),
      ),
    ).rejects.toMatchObject({ code: 'job_not_found' });
    expect(await stored()).toEqual(before);
  });

  // SAFETY: mutation check: CREATE POLICY leak ON decisions.pack USING (true) -> this test failed (W2 rows read in W1 and with no workspace)
  // SAFETY: mutation check: ALTER TABLE decisions.pack DISABLE ROW LEVEL SECURITY -> this test failed (W2 rows read)
  it('RLS alone: in W1 with no WHERE clause only W1 rows come back, and a query without a workspace returns no rows', async () => {
    for (const table of ['pack', 'pack_member', 'decision', 'outbox']) {
      const from = sql`decisions.${sql.identifier(table)}`;
      const inW1 = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from ${from}`),
      );
      expect(new Set(inW1.map((r) => r.workspace_id)), table).toEqual(new Set([w1]));
      expect(await app.execute(sql`select 1 from ${from}`), table).toHaveLength(0);
    }
  });
});

// AIV-P2-010: the ranking reads the job's packs for "Add to decision pack" and "In shortlist pack".
describe('listPacks', () => {
  it("lists the job's packs, newest first, each with its status and members in pack order", async () => {
    const { packId } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Round 3 shortlist',
        members: [{ candidateId: arjun }, { candidateId: sara }],
      }),
    );
    const packs = await as(ZAID, w1, (ctx) => decisions.listPacks(ctx, seniorAi.jobId));
    expect(packs.find((p) => p.id === packId)).toEqual({
      id: packId,
      name: 'Round 3 shortlist',
      status: 'ready',
      preparedAt: NOW,
      candidateIds: [arjun, sara],
    });
    expect(packs.map((p) => p.id)).toContain(shortlist);
    // The hiring owner named on the job reads them too (pack.view).
    expect((await as(HASSAN, w1, (ctx) => decisions.listPacks(ctx, seniorAi.jobId))).map((p) => p.id)).toContain(
      packId,
    );
  });

  it('an interviewer is refused; a hiring owner not granted the job, and another workspace’s member, find no such job', async () => {
    await expect(as(LINA, w1, (ctx) => decisions.listPacks(ctx, seniorAi.jobId))).rejects.toThrow(ForbiddenError);
    await expect(as(FAISAL, w1, (ctx) => decisions.listPacks(ctx, seniorAi.jobId))).rejects.toMatchObject({
      code: 'job_not_found',
    });
    await expect(as(OMAR, w2, (ctx) => decisions.listPacks(ctx, seniorAi.jobId))).rejects.toMatchObject({
      code: 'job_not_found',
    });
  });
});

/** The workspace's packs straight from the table, newest first, as the owner role reads them (no RLS). */
const tablePacks = async (workspaceId: string) =>
  (
    await admin.execute<{ id: string }>(
      sql`select id from decisions.pack where workspace_id = ${workspaceId} order by prepared_at desc, id desc`,
    )
  ).map((r) => r.id);

// AIV-P1-219: the Decision packs page's cross-job read.
describe('listWorkspacePacks', () => {
  it('an admin gets every pack of the workspace, newest first, with its members and its links by state', async () => {
    const { packId } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Shared shortlist',
        members: [{ candidateId: sara }, { candidateId: huda }],
      }),
    );
    // One recipient per share (AIV-P1-218), so each share is one link.
    const share = (module: DecisionsContract) =>
      as(ZAID, w1, async (ctx) => {
        const { links } = await module.sharePack(ctx, {
          packId,
          recipients: [
            { name: 'CPO, Payments', email: 'cpo.payments@example.com', view: { members: [{ candidateId: sara }] } },
          ],
        });
        const [link] = links;
        if (!link) throw new Error('No link was made');
        return link;
      });
    await share(decisions);
    const { shareId } = await share(decisions);
    await as(ZAID, w1, (ctx) => decisions.revokeShare(ctx, shareId));
    // Made 60 days ago, so its 14 days ran out long before NOW.
    await share(createDecisions(workspaces, jobs, assessment, audit, () => new Date(NOW.getTime() - 60 * 86_400_000)));

    const packs = await as(ALEX, w1, (ctx) => decisions.listWorkspacePacks(ctx));
    expect(packs.map((p) => p.id)).toEqual(await tablePacks(w1));
    expect(packs.find((p) => p.id === packId)).toEqual({
      id: packId,
      jobId: seniorAi.jobId,
      name: 'Shared shortlist',
      status: 'ready',
      preparedAt: NOW,
      members: 2,
      links: { active: 1, expired: 1, revoked: 1 },
    });
    expect(packs.find((p) => p.id === shortlist)).toMatchObject({
      name: SHORTLIST,
      members: 3,
      links: { active: 0, expired: 0, revoked: 0 },
    });
    // A recruiter reads the same list.
    expect(await as(ZAID, w1, (ctx) => decisions.listWorkspacePacks(ctx))).toEqual(packs);
  });

  // SAFETY: mutation check: dropped the job lookup and authorize loop from listWorkspacePacks (returned every row) -> this test failed (Faisal got Senior AI Engineer's packs)
  it('a hiring owner gets only the packs of the jobs they are granted; an interviewer is refused', async () => {
    const titles = new Map((await as(ALEX, w1, (ctx) => jobs.listJobs(ctx))).map((j) => [j.id, j.title]));
    const faisal = await as(FAISAL, w1, (ctx) => decisions.listWorkspacePacks(ctx));
    expect(faisal.length).toBeGreaterThan(0);
    expect(new Set(faisal.map((p) => titles.get(p.jobId)))).toEqual(new Set(['Staff Backend Engineer']));
    const hassan = await as(HASSAN, w1, (ctx) => decisions.listWorkspacePacks(ctx));
    expect(new Set(hassan.map((p) => p.jobId))).toEqual(new Set([seniorAi.jobId]));
    await expect(as(LINA, w1, (ctx) => decisions.listWorkspacePacks(ctx))).rejects.toThrow(ForbiddenError);
  });

  // The jobs port here finds any id, so only the repository's workspace filter and RLS on decisions.pack stand between
  // W1 and W2's packs.
  // SAFETY: mutation check: removed the workspace filter from infrastructure/workspacePacks.ts -> this test still passed (RLS)
  // SAFETY: mutation check: removed the workspace filter and ALTER TABLE decisions.pack DISABLE ROW LEVEL SECURITY -> this test failed (W2's pack listed in W1)
  it("another workspace's packs never appear, even with the job check out of the way", async () => {
    const anyJob = {
      getJob: async (_ctx: WorkspaceContext, id: string) => ({ id, clientId: null, hiringOwnerUserId: null }),
    } as unknown as Pick<JobsContract, 'getJob'>;
    const open = createDecisions(workspaces, anyJob, assessment, audit, () => NOW);
    const w2Packs = await tablePacks(w2);
    expect(w2Packs.length).toBeGreaterThan(0);
    expect((await as(ALEX, w1, (ctx) => open.listWorkspacePacks(ctx))).map((p) => p.id)).toEqual(await tablePacks(w1));
    expect((await as(OMAR, w2, (ctx) => open.listWorkspacePacks(ctx))).map((p) => p.id)).toEqual(w2Packs);
  });
});

// AIV-P1-139: who added each member and when, and the audit of a pack and its members (AGENTS.md 3.6).
describe('Scenario: Pack creation and member additions are audited', () => {
  let round4: string;

  // SAFETY: mutation check: removed auditPackCreated and the auditMemberAdded loop from createPack -> this test failed (no entries)
  // SAFETY: mutation check: dropped `note: reason` from auditMemberAdded in composition.ts -> this test failed (no note, AIV-P1-165)
  // SAFETY: mutation check: added the pack's name to pack.created's after -> this test failed (after compared exactly; the
  // audit module's own check catches emails and phone numbers only, not names)
  it('Zaid creates a pack with Sara: one pack.created, one pack.member_added, and Sara added by Zaid at the time', async () => {
    ({ packId: round4 } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Round 4',
        members: [{ candidateId: sara }],
      }),
    ));
    const pack = await as(ZAID, w1, (ctx) => decisions.getPack(ctx, round4));
    expect(pack?.members).toEqual([expect.objectContaining({ candidateId: sara, addedBy: ZAID, addedAt: NOW })]);
    expect(await packAudits(round4)).toEqual([
      expect.objectContaining({
        action: 'pack.created',
        actor: { type: 'user', id: ZAID },
        occurredAt: NOW,
        note: 'Shortlist for the hiring decision',
        after: { jobId: seniorAi.jobId, rubricVersionId: seniorAi.rubric.versionId },
      }),
    ]);
    expect(await memberAudits(round4, sara)).toEqual([
      expect.objectContaining({
        actor: { type: 'user', id: ZAID },
        occurredAt: NOW,
        note: 'Shortlist for the hiring decision',
        after: { packId: round4, jobId: seniorAi.jobId, assessmentId: expect.any(String), position: 0 },
      }),
    ]);
  });

  // SAFETY: mutation check: removed the auditMemberAdded loop from addMembers -> this test failed (no entry for Arjun)
  it('Alex adds Arjun and Sara again: only Arjun is added, by Alex, and only he is audited', async () => {
    expect(
      await as(ALEX, w1, (ctx) =>
        decisions.addMembers(
          ctx,
          round4,
          [{ candidateId: sara }, { candidateId: arjun }],
          'Shortlist for the hiring decision',
        ),
      ),
    ).toEqual({ added: 1 });
    const members = (await as(ALEX, w1, (ctx) => decisions.getPack(ctx, round4)))?.members ?? [];
    expect(members.map((m) => [m.candidateId, m.addedBy])).toEqual([
      [sara, ZAID],
      [arjun, ALEX],
    ]);
    expect(await memberAudits(round4, arjun)).toEqual([
      expect.objectContaining({ actor: { type: 'user', id: ALEX }, after: expect.objectContaining({ position: 1 }) }),
    ]);
    expect(await memberAudits(round4, sara)).toHaveLength(1);
  });

  it('a rolled-back add writes no member and no audit entry (same transaction)', async () => {
    const before = [await stored(), (await memberAudits(round4, huda)).length];
    await expect(
      as(ZAID, w1, async (ctx) => {
        await decisions.addMembers(ctx, round4, [{ candidateId: huda }], 'Shortlist for the hiring decision');
        throw new Error('rolled back');
      }),
    ).rejects.toThrow('rolled back');
    expect([await stored(), (await memberAudits(round4, huda)).length]).toEqual(before);
  });

  // SAFETY: mutation check: ALTER TABLE decisions.pack_member DROP CONSTRAINT pack_member_added_check -> this test failed ('ok')
  it('the database refuses a member with who added it but not when, and keeps older members with neither', async () => {
    expect(
      await rawInW1(sql`insert into decisions.pack_member (workspace_id, pack_id, candidate_id, assessment_id,
        backed_score, upper_bound, position, added_by) values (${w1}, ${round4}, ${huda}, gen_random_uuid(), 1, 2, 9, ${ZAID})`),
    ).toBe('23514');
    expect(
      await rawInW1(sql`insert into decisions.pack_member (workspace_id, pack_id, candidate_id, assessment_id,
        backed_score, upper_bound, position) values (${w1}, ${round4}, ${huda}, gen_random_uuid(), 1, 2, 9)`),
    ).toBe('ok');
    // Nor may the app role rewrite who added a member (0001_force_rls_and_grants.sql grants no UPDATE).
    expect(await rawInW1(sql`update decisions.pack_member set added_by = ${ALEX} where pack_id = ${round4}`)).toBe(
      '42501',
    );
  });
});

/** The pack's latest event of `type` from the outbox, as the relay would send it. */
const eventOf = async (workspaceId: string, packId: string, type: string): Promise<Envelope> => {
  const [row] = await admin.execute<{ id: string; payload: unknown; occurred_at: Date }>(
    sql`select id, payload, occurred_at from decisions.outbox
      where type = ${type} and payload->>'packId' = ${packId} order by occurred_at desc limit 1`,
  );
  if (!row) throw new Error(`No ${type} in decisions.outbox`);
  const occurredAt = new Date(row.occurred_at).toISOString();
  return { id: row.id, type, workspaceId, payload: row.payload, occurredAt, correlationId: null };
};
const summaries = (packId: string) =>
  admin.execute<{ candidate_id: string; status: string }>(
    sql`select candidate_id, status from decisions.member_summary where pack_id = ${packId} order by candidate_id`,
  );
const byCandidate = async (packId: string) =>
  Object.fromEntries((await summaries(packId)).map((r) => [r.candidate_id, r.status]));

// AIV-P2-011: the worker's summary of each pack member, as apps/backend/worker wires it, against real PostgreSQL. The
// model is the fake provider: Arjun's answer cites a source he was never given, the others a valid one.
describe('Scenario: Pack summaries are written once per member, cited, by the worker', () => {
  const VALID = JSON.stringify({
    strengths: [
      {
        text: 'The candidate wrote a synthetic work sample.',
        citations: [{ sourceId: 'S2', quote: 'Synthetic work sample' }],
      },
    ],
    risks: [
      {
        text: 'Arabic and bilingual NLP rests on a claim.',
        citations: [{ sourceId: 'S1', quote: 'Arabic and bilingual NLP, mandatory, 20% of the weight' }],
      },
    ],
    round1: null,
    recommendation: {
      action: 'advance',
      focus: 'probe arabic and bilingual NLP',
      citations: [{ sourceId: 'S1', quote: 'Work meets the need' }],
    },
  });
  // Noura's Retrieval level is the Round 1 interview's alone (AIV-P1-117): her strength cites the interview note (S4,
  // after the facts, her write-up and her Arabic claim) and her one open gap, Arabic, is a risk citing its facts line.
  const NOTE = 'walked through the evaluation set she built for the search service';
  const NOURA = JSON.stringify({
    strengths: [
      {
        text: 'In Round 1 the candidate walked through an evaluation set of their own.',
        citations: [{ sourceId: 'S4', quote: NOTE }],
      },
    ],
    risks: [
      {
        text: 'Arabic and bilingual NLP rests on a claim.',
        citations: [{ sourceId: 'S1', quote: 'Arabic and bilingual NLP, mandatory, 20% of the weight' }],
      },
    ],
    round1: null,
    recommendation: {
      action: 'advance',
      focus: 'arabic and bilingual NLP',
      citations: [{ sourceId: 'S1', quote: 'the Round 1 interview alone meets it on another 40%' }],
    },
  });
  // Arjun's Arabic line is the only one resting on a claim alone; his answer cites S9, which he was never given.
  const fixtures = [
    { when: 'the Round 1 interview shows level 3', completion: NOURA },
    {
      when: 'a claim with nothing to inspect, level 3 if it holds',
      completion: VALID.replace('"sourceId":"S2"', '"sourceId":"S9"'),
    },
  ];
  const client = createAiClient({
    provider: fakeProvider({ fixtures, completion: VALID }),
    budget: memoryTokenBudget(),
    sleep: async () => undefined,
  });
  // Every request the worker sends, kept to count the model calls and read what the model was shown.
  const requests: Parameters<AiClient['generateStructured']>[0][] = [];
  const ai: Pick<AiClient, 'generateStructured'> = {
    generateStructured: (request) => {
      requests.push(request);
      return client.generateStructured(request);
    },
  };
  const schedule = vi.fn(async (_queue: string, _envelope: Envelope, _at: Date) => '1');
  const consumer = () =>
    createConsumer({
      db: app,
      queue: PACK_SUMMARY_QUEUE,
      // As apps/backend/worker wires it.
      handlers: createPackSummaryHandlers({
        ai,
        approvedRubric: createApprovedRubricReads().approvedRubric,
        snapshot: readAssessmentAsSystem,
        evidence: readEvidenceForJobAsSystem,
        identifiersOf: async (tx, workspaceId, candidateId) => {
          const person = await readPersonAsSystem(tx, workspaceId, candidateId);
          return person && { names: [person.displayName], emails: person.emails, phones: person.phones };
        },
        scheduler: { schedule, cancel: async () => undefined },
        now: () => NOW,
      }),
      now: () => NOW,
    });

  /** Delivers the envelope as Service Bus would, and returns how it was settled. */
  const deliver = async (envelope: Envelope) => {
    const settled: string[] = [];
    const delivery: Delivery = {
      body: envelope,
      deliveryCount: 1,
      complete: async () => void settled.push('complete'),
      abandon: async () => void settled.push('abandon'),
      deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
    };
    await consumer().handle(delivery);
    return settled;
  };
  let effects: Awaited<ReturnType<typeof sideEffects>>;
  let audits: number;
  beforeAll(async () => {
    effects = await sideEffects();
    audits = await count('audit.entry');
  });

  // SAFETY: mutation check: summarisePack skipped the `done` check -> this test failed (six model calls)
  it("the shortlist's PackReady.v1: Sara and Huda get a cited summary; delivered again, nothing more is called or written", async () => {
    const ready = await eventOf(w1, shortlist, 'PackReady.v1');
    expect(await deliver(ready)).toEqual(['complete']);
    expect(await byCandidate(shortlist)).toEqual({ [sara]: 'ready', [arjun]: 'unavailable', [huda]: 'ready' });
    expect(requests).toHaveLength(3);
    const sent = JSON.stringify(requests.map((request) => request.sources));
    // Sara's facts are those of the 87 snapshot she joined with (Arabic at level 1), not of her later 100 (level 5).
    expect(sent).toContain('shows level 1, short of the need; claims would take it to level 5');
    // Every call names the person, so the client replaces her name in every source (ADR-006 point 7).
    expect(requests.map((request) => request.identifiers?.names.length)).toEqual([1, 1, 1]);
    // The same message again (the inbox), and the same event as a new message (each member has its summary).
    expect(await deliver(ready)).toEqual(['complete']);
    expect(await deliver({ ...ready, id: crypto.randomUUID() })).toEqual(['complete']);
    expect(requests).toHaveLength(3);
    expect(await summaries(shortlist)).toHaveLength(3);
  });

  it("Sara's card cites the item by id and the facts as the assessment, from the snapshot she joined with", async () => {
    const pack = await as(HASSAN, w1, (ctx) => decisions.getPack(ctx, shortlist));
    const card = pack?.summaries.find((s) => s.candidateId === sara);
    const items = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, seniorAi.jobId));
    expect(card).toMatchObject({ status: 'ready', promptVersion: SUMMARISE_MEMBER_VERSION });
    const [strength] = card?.summary?.strengths ?? [];
    expect(strength?.citations).toEqual([
      {
        itemId: expect.any(String),
        label: expect.stringMatching(/^Write-up /),
        quote: 'Synthetic work sample',
        claim: false,
      },
    ]);
    expect(items.map((i) => i.id)).toContain(strength?.citations[0]?.itemId);
    // AIV-P1-270, "Code decides the action, whatever the model answers": the stub model answers "advance" (SARA
    // above), but her snapshot proves Arabic and bilingual NLP, mandatory, at level 1 where the job needs 3, so the
    // stored action is "hold" with that competency as its focus: evidence to request, never a rejection.
    // SAFETY: mutation check: removed the mandatory test from recommendedAction -> this expectation failed ("advance")
    expect(card?.summary?.recommendation).toEqual({
      action: 'hold',
      focus: 'probe arabic and bilingual NLP',
      citations: [{ itemId: null, label: 'Assessment', quote: 'Work meets the need', claim: false }],
    });
  });

  // SAFETY: mutation check: summarisePack stored the answer as ready when summarise returned 'failed' -> this test failed
  it("Scenario: Generated text without a valid citation is not shown: Arjun's answer cites a source outside his snapshot, so it is stored unavailable", async () => {
    const pack = await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist));
    expect(pack?.summaries.find((s) => s.candidateId === arjun)).toMatchObject({
      status: 'unavailable',
      promptVersion: null,
      summary: null,
    });
  });

  it('the recommendation decides nothing: no stage, decision, notification, other outbox or audit entry is written', async () => {
    expect(await sideEffects()).toEqual(effects);
    expect(await count('audit.entry')).toBe(audits);
  });

  it('a member added later is announced (PackMembersAdded.v1) and summarised alone', async () => {
    const { packId } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Round 2 reserve',
        members: [{ candidateId: huda }],
      }),
    );
    expect(await deliver(await eventOf(w1, packId, 'PackReady.v1'))).toEqual(['complete']);
    await as(ZAID, w1, (ctx) =>
      decisions.addMembers(ctx, packId, [{ candidateId: arjun }], 'Shortlist for the hiring decision'),
    );
    const calls = requests.length;
    expect(await deliver(await eventOf(w1, packId, 'PackMembersAdded.v1'))).toEqual(['complete']);
    expect(requests).toHaveLength(calls + 1);
    expect(await byCandidate(packId)).toEqual({ [huda]: 'ready', [arjun]: 'unavailable' });
  });

  // AIV-P2-093: a level raised by a Round 1 scorecard is the interview's, never inspected work.
  it("Noura's Retrieval level, raised by her Round 1 scorecard, is told as the interview's: no work inspected, the note a source, her card ready", async () => {
    const retrieval = seniorAi.rubric.competencies[1]?.id ?? '';
    const noura = await apply(w1, ALEX, seniorAi.jobId, 'Noura Al Ketbi');
    // Work meets the need on LLM systems (40%); Arabic is a claim; Retrieval has nothing until the interview.
    const snapshot = await assess(w1, ALEX, seniorAi, noura, [
      [0, 4, 'proven'],
      [2, 4, 'claim'],
    ]);
    const interviewId = crypto.randomUUID();
    // As apps/web wires the scorecard (AIV-P1-117), with the interviews contract's `getInterview` stubbed.
    const scoring = createAssessment(
      workspaces,
      audit,
      jobs,
      () => NOW,
      createCandidateJobResolver(jobs),
      undefined,
      undefined,
      {
        evidenceForJob: readEvidenceForJobAsSystem,
        interviewOf: async () => ({
          candidateId: noura,
          jobId: seniorAi.jobId,
          competencyIds: [retrieval],
          status: 'in_progress',
        }),
      },
    );
    await as(ALEX, w1, async (ctx) => {
      const ratings = {
        assessmentId: snapshot.id,
        interviewId,
        changes: [{ competencyId: retrieval, rating: 'clearly_shown' as const }],
      };
      const { previewId } = await scoring.previewScoreChange(ctx, ratings);
      const { itemIds } = await evidence.recordEvidence(ctx, {
        candidateId: noura,
        source: {
          kind: 'interview_note',
          label: "Interviewer's summary, 17 Nov",
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: null,
          checkMethod: null,
        },
        items: [
          {
            excerpt: NOTE,
            excerptSpan: null,
            provenance: 'submitted',
            strength: 'medium',
            limit: "The interviewer's summary of the interview: their word, not inspected work.",
            competencies: [{ jobId: seniorAi.jobId, competencyId: retrieval, level: 3 }],
          },
        ],
        synthetic: true,
      });
      const raised = await scoring.applyScoreChange(ctx, {
        ...ratings,
        previewId,
        reason: 'Defended the evaluation design',
        idempotencyKey: crypto.randomUUID(),
        writeUpItemIds: itemIds,
      });
      expect(raised.competencies.find((c) => c.competencyId === retrieval)?.proven.itemIds).toContain(interviewId);
    });
    const { packId } = await as(ZAID, w1, (ctx) =>
      decisions.createPack(ctx, {
        reason: 'Shortlist for the hiring decision',
        jobId: seniorAi.jobId,
        name: 'Round 2 interview-backed',
        members: [{ candidateId: noura }],
      }),
    );
    expect(await deliver(await eventOf(w1, packId, 'PackReady.v1'))).toEqual(['complete']);
    expect(await byCandidate(packId)).toEqual({ [noura]: 'ready' });
    const sources = requests.at(-1)?.sources ?? [];
    const facts = sources[0]?.text ?? '';
    expect(facts).toContain(
      'Retrieval and evaluation, mandatory, 40% of the weight, needs level 3: the Round 1 interview shows level 3, which meets the need; no work has been inspected for it.',
    );
    // The share does not count the interview's level as work.
    expect(facts).toContain('Work meets the need on competencies holding 40% of the weight;');
    expect(facts).toContain('the Round 1 interview alone meets it on another 40%');
    expect(sources).toContainEqual(expect.objectContaining({ kind: 'interview', text: NOTE }));
  });

  it("Job scope and isolation: the job's hiring owner reads the summaries; another job's hiring owner, an interviewer and another workspace do not", async () => {
    expect((await as(HASSAN, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.summaries).toHaveLength(3);
    expect(await as(FAISAL, w1, (ctx) => decisions.getPack(ctx, shortlist))).toBeNull();
    await expect(as(LINA, w1, (ctx) => decisions.getPack(ctx, shortlist))).rejects.toBeInstanceOf(ForbiddenError);
    expect(await as(OMAR, w2, (ctx) => decisions.getPack(ctx, shortlist))).toBeNull();
  });

  // SAFETY: mutation check: CREATE POLICY leak ON decisions.member_summary USING (true) -> this test failed (W2 rows read in W1)
  it('RLS alone: in W1 with no WHERE clause only W1 summaries come back, and none without a workspace', async () => {
    // W2's pack, summarised in W2, so there is another workspace's row to leak.
    const [w2Pack] = await admin.execute<{ id: string }>(sql`select id from decisions.pack where workspace_id = ${w2}`);
    expect(await deliver(await eventOf(w2, w2Pack?.id ?? '', 'PackReady.v1'))).toEqual(['complete']);
    expect(await admin.execute(sql`select 1 from decisions.member_summary where workspace_id = ${w2}`)).toHaveLength(1);
    for (const table of ['member_summary', 'inbox']) {
      const from = sql`decisions.${sql.identifier(table)}`;
      const inW1 = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from ${from}`),
      );
      expect(new Set(inW1.map((r) => r.workspace_id)), table).toEqual(new Set([w1]));
      expect(await app.execute(sql`select 1 from ${from}`), table).toHaveLength(0);
    }
  });

  // SAFETY: mutation check: removed the REVOKE on decisions.member_summary from 0004 -> this test failed ('ok')
  it('the database keeps a summary as written: the app role can neither change nor delete it, nor write a ready one with no text', async () => {
    expect(await rawInW1(sql`update decisions.member_summary set status = 'ready' where pack_id = ${shortlist}`)).toBe(
      '42501',
    );
    expect(await rawInW1(sql`delete from decisions.member_summary where pack_id = ${shortlist}`)).toBe('42501');
    const [round3] = await admin.execute<{ id: string }>(
      sql`select id from decisions.pack where workspace_id = ${w1} and name = 'Round 3'`,
    );
    expect(
      await rawInW1(sql`insert into decisions.member_summary (workspace_id, pack_id, candidate_id, status, created_at)
        values (${w1}, ${round3?.id ?? ''}, ${arjun}, 'ready', now())`),
    ).toBe('23514');
  });
});

/** Rows of the note and the facts, and the audit of what is known about Sara (AIV-P1-174). */
const stores = () => Promise.all(['decisions.pack_note', 'decisions.member_facts'].map(count));
const factsAudits = async () =>
  (await audit.listFor(w1, { type: 'candidate', id: sara })).filter((e) => e.action === 'pack.member.facts.updated');

// AIV-P1-174: the recruiter's note for the hiring owner and what they know about each member, not checked by Credalent.
describe('The recruiter’s pack note and what the recruiter knows about each candidate', () => {
  const NOTE = 'Sara and Arjun are both free next week. Huda needs a Sunday slot.';
  const SARA_FACTS = {
    notice: 30,
    salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'AED' as const },
    location: 'Dubai',
    languages: ['English', 'Arabic'],
    availability: 'Weekdays after 4 pm',
  };
  it('Scenario: The recruiter saves a note for the hiring owner: shown on the pack, audited without its text', async () => {
    await as(ZAID, w1, (ctx) => decisions.setPackNote(ctx, shortlist, NOTE));
    expect((await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.note).toBe(NOTE);
    const entries = (await packAudits(shortlist)).filter((e) => e.action === 'pack.note.updated');
    expect(entries).toMatchObject([
      { actor: { type: 'user', id: ZAID }, occurredAt: NOW, subject: { type: 'pack', id: shortlist } },
    ]);
    expect(JSON.stringify(entries)).not.toContain('Sunday');
  });

  // SAFETY: mutation check: put `location: facts.location` in pack.member.facts.updated's after -> this test failed (Dubai in the entry)
  it('Scenario: The recruiter records what she knows about one candidate: salary in minor units, the field names audited', async () => {
    await as(ZAID, w1, (ctx) => decisions.setMemberFacts(ctx, shortlist, sara, SARA_FACTS));
    const [row] = await admin.execute(
      sql`select salary_min_minor, salary_max_minor, salary_currency from decisions.member_facts where candidate_id = ${sara}`,
    );
    expect(row).toEqual({ salary_min_minor: 3_500_000, salary_max_minor: 4_500_000, salary_currency: 'AED' });
    expect((await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.facts).toEqual([
      { candidateId: sara, ...SARA_FACTS },
    ]);
    const entries = await factsAudits();
    expect(entries.map((e) => [e.actor, e.after])).toEqual([
      [
        { type: 'user', id: ZAID },
        { packId: shortlist, jobId: seniorAi.jobId, fields: 'notice,salary,location,languages,availability' },
      ],
    ]);
    expect(JSON.stringify(entries)).not.toMatch(/Dubai|AED|Weekdays after 4 pm|English|3500000/);
  });

  it('Scenario: Clearing a value: Sara has no stored salary, and the audit entry names "salary"', async () => {
    await as(ZAID, w1, (ctx) => decisions.setMemberFacts(ctx, shortlist, sara, { ...SARA_FACTS, salary: null }));
    const [row] = await admin.execute(
      sql`select salary_min_minor, salary_max_minor, salary_currency from decisions.member_facts where candidate_id = ${sara}`,
    );
    expect(row).toEqual({ salary_min_minor: null, salary_max_minor: null, salary_currency: null });
    expect((await factsAudits()).at(-1)?.after?.fields).toBe('salary');
  });

  it('Scenario Outline: Invalid values are refused, naming the field, and nothing is stored or audited', async () => {
    const before = [await stores(), (await factsAudits()).length, (await packAudits(shortlist)).length];
    for (const [facts, message] of [
      [{ salary: { minMinor: 4_500_000, maxMinor: 3_500_000, currency: 'AED' } }, 'decisionPack.facts.salary.range'],
      [{ salary: { minMinor: 3_500_000, maxMinor: 4_500_000, currency: 'EUR' } }, 'decisionPack.facts.salary.currency'],
      [{ salary: { minMinor: 3_500_000.5, maxMinor: 4_500_000, currency: 'AED' } }, 'decisionPack.facts.salary.range'],
      [{ notice: 200 }, 'decisionPack.facts.notice.range'],
      [{ languages: ['a', 'b', 'c', 'd', 'e', 'f', 'g'] }, 'decisionPack.facts.languages.max'],
    ] as const) {
      const error = await as(ZAID, w1, (ctx) =>
        decisions.setMemberFacts(ctx, shortlist, sara, { ...SARA_FACTS, ...facts } as never),
      ).catch((e: unknown) => e);
      expect(String(error)).toContain(message);
      expect(String(error)).not.toMatch(/Dubai|4500000|EUR/);
    }
    const note = await as(ZAID, w1, (ctx) => decisions.setPackNote(ctx, shortlist, 'x'.repeat(1001))).catch(
      (e: unknown) => e,
    );
    expect(String(note)).toContain('decisionPack.note.max');
    expect([await stores(), (await factsAudits()).length, (await packAudits(shortlist)).length]).toEqual(before);
  });

  // SAFETY: mutation check: dropped member_facts_salary_check and member_facts_languages_check in 0008 -> this test failed ('ok')
  it('the database refuses each invalid row inserted directly, and the app role may not delete one', async () => {
    const insert = (columns: ReturnType<typeof sql>, values: ReturnType<typeof sql>) =>
      rawInW1(sql`insert into decisions.member_facts (workspace_id, pack_id, candidate_id, updated_by, updated_at, ${columns})
        values (${w1}, ${shortlist}, ${huda}, ${ZAID}, now(), ${values})`);
    expect(await insert(sql`notice_days`, sql`200`)).toBe('23514');
    expect(await insert(sql`salary_min_minor, salary_max_minor, salary_currency`, sql`4500000, 3500000, 'AED'`)).toBe(
      '23514',
    );
    expect(await insert(sql`salary_min_minor, salary_max_minor, salary_currency`, sql`3500000, 4500000, 'EUR'`)).toBe(
      '23514',
    );
    expect(await insert(sql`salary_min_minor`, sql`3500000`)).toBe('23514');
    expect(await insert(sql`languages`, sql`array['a','b','c','d','e','f','g']`)).toBe('23514');
    expect(await insert(sql`languages`, sql`array[${'x'.repeat(41)}]`)).toBe('23514');
    expect(await insert(sql`location`, sql`${'x'.repeat(81)}`)).toBe('23514');
    expect(await insert(sql`availability`, sql`''`)).toBe('23514');
    expect(await insert(sql`languages`, sql`array['English', 'Arabic']`)).toBe('ok');
    expect(
      await rawInW1(sql`insert into decisions.pack_note (workspace_id, pack_id, note, updated_by, updated_at)
        values (${w1}, ${crypto.randomUUID()}, 'Note', ${ZAID}, now())`),
    ).toBe('23503');
    expect(
      await rawInW1(sql`update decisions.pack_note set note = ${'x'.repeat(1001)} where pack_id = ${shortlist}`),
    ).toBe('23514');
    // SAFETY: mutation check: removed the REVOKE DELETE on decisions.member_facts from 0008 -> this test failed ('ok')
    expect(await rawInW1(sql`delete from decisions.member_facts where pack_id = ${shortlist}`)).toBe('42501');
    expect(await rawInW1(sql`delete from decisions.pack_note where pack_id = ${shortlist}`)).toBe('42501');
  });

  // SAFETY: mutation check: removed authorize(ctx, 'pack.prepare', job) from preparing() in packs.ts -> this test failed (Hassan's note stored)
  it('Scenario Outline: Only the job’s recruiters and admins may write: the hiring owner and an interviewer are refused, nothing stored or audited', async () => {
    const before = [await stores(), (await factsAudits()).length, (await packAudits(shortlist)).length];
    for (const userId of [HASSAN, LINA]) {
      await expect(as(userId, w1, (ctx) => decisions.setPackNote(ctx, shortlist, 'Hidden'))).rejects.toThrow(
        ForbiddenError,
      );
      await expect(
        as(userId, w1, (ctx) => decisions.setMemberFacts(ctx, shortlist, sara, { ...SARA_FACTS, notice: 0 })),
      ).rejects.toThrow(ForbiddenError);
    }
    expect([await stores(), (await factsAudits()).length, (await packAudits(shortlist)).length]).toEqual(before);
    // The page offers no form to the hiring owner; the recruiter and the admin get them.
    expect((await as(HASSAN, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.mayPrepare).toBe(false);
    expect((await as(ZAID, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.mayPrepare).toBe(true);
    expect((await as(ALEX, w1, (ctx) => decisions.getPack(ctx, shortlist)))?.mayPrepare).toBe(true);
  });

  // SAFETY: mutation check: moved auditFactsUpdated before saveFacts in setMemberFacts -> this test failed (no row when audited)
  it('the audit entry is the last write, in the same transaction: a failed audit stores nothing', async () => {
    const seen: number[] = [];
    const checking = createDecisions(
      workspaces,
      jobs,
      assessment,
      {
        record: async (ctx, entry) => {
          const [row] = await ctx.tx.execute<{ n: number }>(
            sql`select count(*)::int as n from decisions.member_facts where candidate_id = ${arjun}`,
          );
          seen.push(row?.n ?? 0);
          if (entry.action === 'pack.member.facts.updated') throw new Error('audit unavailable');
        },
      },
      () => NOW,
    );
    await expect(
      as(ZAID, w1, (ctx) => checking.setMemberFacts(ctx, shortlist, arjun, { ...SARA_FACTS, location: 'Riyadh' })),
    ).rejects.toThrow('audit unavailable');
    expect(seen).toEqual([1]);
    expect(await admin.execute(sql`select 1 from decisions.member_facts where candidate_id = ${arjun}`)).toHaveLength(
      0,
    );
  });

  // SAFETY: mutation check: CREATE POLICY leak ON decisions.pack_note USING (true) and DISABLE ROW LEVEL SECURITY on
  // decisions.member_facts, in 0008 -> this test failed (Gulf Talent Partners' rows read in W1)
  it('Scenario: Two-layer tenancy holds for both tables: with no workspace filter, RLS returns no row of W2', async () => {
    const [w2Member] = await admin.execute<{ pack_id: string; candidate_id: string }>(
      sql`select pack_id, candidate_id from decisions.pack_member where workspace_id = ${w2} limit 1`,
    );
    if (!w2Member) throw new Error('W2 has no pack');
    await as(OMAR, w2, (ctx) => decisions.setPackNote(ctx, w2Member.pack_id, 'Karim prefers mornings.'));
    await as(OMAR, w2, (ctx) =>
      decisions.setMemberFacts(ctx, w2Member.pack_id, w2Member.candidate_id, { ...SARA_FACTS, location: 'Riyadh' }),
    );
    for (const table of ['pack_note', 'member_facts']) {
      const from = sql`decisions.${sql.identifier(table)}`;
      const inW1 = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from ${from}`),
      );
      expect(new Set(inW1.map((r) => r.workspace_id)), table).toEqual(new Set([w1]));
      expect(await app.execute(sql`select 1 from ${from}`), table).toHaveLength(0);
    }
    // Through the module, W1 cannot write to W2's pack either.
    await expect(as(ALEX, w1, (ctx) => decisions.setPackNote(ctx, w2Member.pack_id, 'Note'))).rejects.toMatchObject({
      code: 'pack_not_found',
    });
  });

  // SAFETY: mutation check: dropped the member_facts and pack_note deletes from 0008's purge_synthetic_packs -> this test failed (23503)
  it("the demo seed's reset deletes the note and the facts with the packs, in its own workspace only", async () => {
    await as(ALEX, w1, (ctx) => decisions.purgeSyntheticPacks(ctx));
    for (const table of ['pack_note', 'member_facts']) {
      const rows = await admin.execute<{ workspace_id: string }>(
        sql`select workspace_id from decisions.${sql.identifier(table)}`,
      );
      expect(new Set(rows.map((r) => r.workspace_id)), table).toEqual(new Set([w2]));
    }
  });
});
