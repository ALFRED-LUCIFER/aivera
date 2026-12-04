import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AssessmentContract } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { EvidenceContract, Provenance, Strength } from '@credalent/evidence';
import { createEvidence, readJobEvidenceAsSystem } from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { createApplicationReads, createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type Role, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { receiveConfirmed } from './confirmedBatch.ts';

// AIV-P1-105: the job's evidence by competency (assessment's `evidenceByCompetency`, evidence's `listOpenRequests`)
// against real PostgreSQL as the non-owner aivera_app role: the ranking's order and approved version, the strength word
// per competency from the cited items, the job scope (interviewers refused), and row-level security. The modules are
// built as the app's composition root builds them (apps/web/src/server). Synthetic cast only (personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of the demo workspace
const RANA = '0190d4a2-0000-7000-8000-0000000052aa'; // recruiter
const HEAD = '0190d4a2-0000-7000-8000-0000000052bb'; // Head of Engineering, hiring owner of Senior AI Engineer
const RAMI = '0190d4a2-0000-7000-8000-0000000052dd'; // interviewer, granted Senior AI Engineer
const OMAR = '0190d4a2-0000-7000-8000-0000000052cc'; // admin of Gulf Talent Partners
const NOW = new Date('2026-11-20T09:00:00.000Z');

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
let spd: string; // Senior Product Designer, no approved rubric
let versionId: string;
let names: Map<string, string>; // competency name by id
let sara: string;
let daniel: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

// [name, weight, level needed]: the Senior AI Engineer rubric of the Rubric artboard, version 2.
const RUBRIC: [string, number, number][] = [
  ['LLM systems in production', 25, 4],
  ['Retrieval and evaluation', 20, 4],
  ['Python service engineering', 15, 3],
  ['Cost and reliability', 15, 2],
  ['Arabic and bilingual NLP', 10, 2],
  ['Product judgement', 15, 3],
];

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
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
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    readJobEvidenceAsSystem,
  );

  const newWorkspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  const addMember = (userId: string, role: Role) =>
    withWorkspace(app, demo, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${userId}, ${role}, 'active')`,
      ),
    );
  const newJob = (userId: string, workspaceId: string, title: string, hiringOwnerUserId: string | null = null) =>
    as(
      userId,
      workspaceId,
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
  const apply = async (displayName: string, n: number) =>
    (
      await as(ALEX, demo, (ctx) =>
        receiveConfirmed(intake, ctx, {
          jobId: sae,
          person: {
            displayName,
            identifiers: [{ type: 'cv_hash', value: String(n).padStart(64, '0') }],
            synthetic: true,
          },
          source: 'linkedin',
          fileIds: [crypto.randomUUID()],
        }),
      )
    ).personId;

  demo = await newWorkspace('Demo hiring team', ALEX);
  gulf = await newWorkspace('Gulf Talent Partners', OMAR);
  await addMember(RANA, 'recruiter');
  await addMember(HEAD, 'hiring_owner');
  await addMember(RAMI, 'interviewer');
  sae = await newJob(ALEX, demo, 'Senior AI Engineer', HEAD);
  spd = await newJob(ALEX, demo, 'Senior Product Designer');
  await as(ALEX, demo, (ctx) => workspaces.grantJobAccess(ctx, { userId: RAMI, jobId: sae }));
  const competencies: Competency[] = RUBRIC.map(([name, weightPercent, levelNeeded]) => ({
    name,
    evidenceExpected: 'A repository, a document or a reference',
    weightPercent,
    levelNeeded,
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
  versionId = rubric.id;
  names = new Map(rubric.competencies.map((c) => [c.id, c.name]));
  const id = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';

  sara = await apply('Sara Al Qahtani', 1);
  daniel = await apply('Daniel Novak', 2);
  await apply('Youssef Aziz', 3); // applied, not assessed: not a row

  const work = (candidateId: string, competency: string, level: number, provenance: Provenance, strength: Strength) =>
    as(ALEX, demo, (ctx) =>
      evidence.recordEvidence(ctx, {
        candidateId,
        source: {
          kind: provenance === 'claim' ? 'cv' : 'repository',
          label: `${competency} source`,
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: provenance === 'corroborated' ? NOW : null,
          checkMethod: provenance === 'corroborated' ? 'Commit history' : null,
        },
        items: [
          {
            excerpt: `Synthetic work for ${competency}.`,
            excerptSpan: null,
            provenance,
            strength,
            limit: 'Synthetic evidence for the evidence-by-competency test.',
            competencies: [{ jobId: sae, competencyId: id(competency), level }],
          },
        ],
        synthetic: true,
      }),
    );
  await work(sara, 'LLM systems in production', 5, 'corroborated', 'strong');
  await work(sara, 'LLM systems in production', 3, 'submitted', 'medium');
  await work(sara, 'Python service engineering', 3, 'submitted', 'medium');
  // A CV line stored Supporting: a claim, never read as Supporting work (AGENTS.md 1.6).
  await work(sara, 'Arabic and bilingual NLP', 4, 'claim', 'supporting');
  await work(daniel, 'LLM systems in production', 3, 'submitted', 'medium');
  await work(daniel, 'Cost and reliability', 2, 'submitted', 'supporting');
  for (const candidateId of [sara, daniel])
    await as(ALEX, demo, async (ctx) =>
      assessment.assessCandidate(ctx, {
        candidateId,
        jobId: sae,
        rubric: { versionId: rubric.id, competencies: rubric.competencies },
        evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, sae),
      }),
    );
  await as(ALEX, demo, (ctx) => evidence.createDraftRequest(ctx, { candidateId: sara, jobId: sae }));
}, 180_000);

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

/** Each row as competency name → strength word. */
const read = (userId: string, jobId = sae, workspaceId = demo) =>
  as(userId, workspaceId, (ctx) => assessment.evidenceByCompetency(ctx, jobId));
const named = (cells: { competencyId: string; strength: Strength | null }[]) =>
  Object.fromEntries(cells.map((c) => [names.get(c.competencyId), c.strength]));

describe('Scenario: The matrix for Senior AI Engineer', () => {
  it("follows the ranking's order and approved version, with the strongest cited strength per competency", async () => {
    const matrix = await read(RANA);
    const ranking = await as(RANA, demo, (ctx) => assessment.listRanking(ctx, sae));
    if (matrix.status !== 'ranked' || ranking.status !== 'ranked') throw new Error('Not ranked');
    expect(matrix.rubricVersionId).toBe(versionId);
    expect(matrix.rows.map((r) => [r.candidateId, r.rank])).toEqual(ranking.rows.map((r) => [r.candidateId, r.rank]));
    expect(matrix.rows.map((r) => r.candidateId)).toEqual([sara, daniel]);
    expect(named(matrix.rows[0]?.cells ?? [])).toEqual({
      'LLM systems in production': 'strong',
      'Retrieval and evaluation': null,
      'Python service engineering': 'medium',
      'Cost and reliability': null,
      'Arabic and bilingual NLP': 'claim',
      'Product judgement': null,
    });
    // Submitted Supporting work backs no level in the score, but it is there to inspect.
    expect(named(matrix.rows[1]?.cells ?? [])).toMatchObject({
      'LLM systems in production': 'medium',
      'Cost and reliability': 'supporting',
    });
  });

  it('gives the hiring owner granted the job the same rows', async () => {
    expect(await read(HEAD)).toEqual(await read(RANA));
  });

  it("lists each candidate's open request for admins and recruiters only", async () => {
    expect(await as(RANA, demo, (ctx) => evidence.listOpenRequests(ctx, sae))).toEqual([
      { candidateId: sara, status: 'draft', sentAt: null, followUpsSent: 0 },
    ]);
    await expect(as(HEAD, demo, (ctx) => evidence.listOpenRequests(ctx, sae))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('Scenario: Before the rubric is approved', () => {
  it('is awaiting the rubric, with no rows', async () => {
    expect(await read(RANA, spd)).toEqual({ status: 'awaiting_rubric' });
  });
});

describe('Scenario: Interviewers do not see other candidates evidence', () => {
  // SAFETY: mutation check: `evidence.matrix` replaced by `candidate.view` in evidenceByCompetency -> this test failed (the rows came back)
  it('refuses an interviewer granted the job, who still reads the ranking', async () => {
    await expect(read(RAMI)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await as(RAMI, demo, (ctx) => assessment.listRanking(ctx, sae))).status).toBe('ranked');
  });

  it('refuses a hiring owner on a job they are not granted', async () => {
    await expect(read(HEAD, spd)).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("Scenario: Another workspace's job", () => {
  it("refuses Gulf Talent Partners' admin the demo workspace's job", async () => {
    await expect(read(OMAR, sae, gulf)).rejects.toBeInstanceOf(ForbiddenError);
  });

  // SAFETY: mutation check: ALTER POLICY result_tenant_isolation ON assessment.result USING (true) WITH CHECK (true) -> this test failed (Sara's and Daniel's results came back)
  it("row-level security alone hides the demo workspace's results, evidence and requests from Gulf Talent Partners", async () => {
    const rows = await withWorkspace(app, gulf, async (tx) => [
      ...(await tx.execute(sql`select candidate_id from assessment.result where job_id = ${sae}`)),
      ...(await tx.execute(sql`select candidate_id from evidence.item where candidate_id in (${sara}, ${daniel})`)),
      ...(await tx.execute(sql`select candidate_id from evidence.request where job_id = ${sae}`)),
    ]);
    expect(rows).toEqual([]);
    expect(await withWorkspace(app, gulf, (tx) => readJobEvidenceAsSystem(tx, demo, [sara, daniel], sae))).toEqual([]);
  });
});
