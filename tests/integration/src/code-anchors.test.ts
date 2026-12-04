import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { CatalogueError, JobError, type CatalogueEditor, type Competency, type JobsContract } from '@credalent/jobs';
import { createCatalogueEditor, createJobs } from '@credalent/jobs/composition';
import type { Role, WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-190: code anchors for "Test automation design" (migration 0029), read through the jobs contract from the
// catalogue version a rubric version was seeded from, on real PostgreSQL as aivera_app. Synthetic cast only.

const repo = join(import.meta.dirname, '..', '..', '..');
const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(repo, 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000c190'; // admin of both workspaces
const RAMI = '0190d4a2-0000-7000-8000-00000000c191'; // Rami Panel, interviewer granted only Staff Backend Engineer
const MAYA = '0190d4a2-0000-7000-8000-00000000c192'; // recruiter in Meridian Talent
const PIA = '0190d4a2-0000-7000-8000-00000000a001'; // platform operator
const NOW = new Date('2026-12-04T09:00:00.000Z');
const TAD = 'Test automation design';
const LEVEL_1 = [
  'Tests only check that a page loads or a call returns',
  'fixed sleeps instead of waits on a condition',
  "tests depend on each other's order or shared state",
];

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let editor: CatalogueEditor;
let demo: string;
let meridian: string;
let qaJob: string;
let qaVersion: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const addMember = (workspaceId: string, userId: string, role: Role) =>
  withWorkspace(app, workspaceId, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${userId}, ${role}, 'active')`,
    ),
  );
const competency = (name: string, weightPercent: number): Competency => ({
  name,
  evidenceExpected: 'Repositories and test suites',
  weightPercent,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'added_by_recruiter',
});
const anchorsOf = (workspaceId: string, versionId: string, userId = ALEX) =>
  as(userId, workspaceId, (ctx) => jobs.codeAnchorsFor(ctx, versionId));
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => 'returned',
    (error: unknown) => (error instanceof JobError ? error.code : Promise.reject(error)),
  );
const draftAt = async () => {
  const draft = (await editor.getEditor()).draft;
  if (!draft) throw new Error('no draft');
  return { version: draft.version, revision: draft.revision };
};
/** Sets the draft's code anchors on the QA job type as no console form can (AIV-P1-190 has none). */
const setDraftAnchors = (anchors: unknown) =>
  admin.execute(sql`update jobs.catalogue_job_type set code_anchors = ${JSON.stringify(anchors)}::jsonb
    where key = 'qa_test_automation' and version = (select version from jobs.catalogue_version where status = 'draft')`);

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  editor = createCatalogueEditor(app, audit, () => NOW);

  const workspace = async (name: string) =>
    (
      await workspaces.createWorkspace({
        name,
        company: name,
        hiringFocus: 'qa_test_automation',
        synthetic: true,
        creatorUserId: ALEX,
      })
    ).id;
  demo = await workspace('Demo Hiring Co');
  meridian = await workspace('Meridian Talent');
  await addMember(demo, RAMI, 'interviewer');
  await addMember(meridian, MAYA, 'recruiter');
  const created = await as(ALEX, demo, (ctx) =>
    jobs.createJobWithDraftRubric(ctx, {
      title: 'QA Automation Engineer',
      jobType: 'qa_test_automation',
      description: 'Synthetic.',
      synthetic: true,
      competencies: [competency(TAD, 60), competency('Stakeholder communication', 40)],
    }),
  );
  qaJob = created.job.id;
  qaVersion = created.rubricVersion.id;
  await as(ALEX, demo, (ctx) => jobs.approveRubric(ctx, qaVersion, 0));
  const backend = await as(ALEX, demo, (ctx) =>
    jobs.createJob(ctx, {
      title: 'Staff Backend Engineer',
      jobType: 'software_engineering',
      description: '',
      synthetic: true,
    }),
  );
  await as(ALEX, demo, (ctx) => workspaces.grantJobAccess(ctx, { userId: RAMI, jobId: backend.id }));
});

afterAll(async () => {
  await Promise.all([app?.$client.end(), admin?.$client.end()]);
  await container?.stop();
});

describe('Feature: Anchored code levels for a competency', () => {
  it('Background: the published version holds "Test automation design" with code anchors', async () => {
    const [latest] = await admin.execute<{ version: number; reason: string }>(
      sql`select version, reason from jobs.catalogue_version where status = 'published' order by version desc limit 1`,
    );
    expect(latest?.version).toBe(2);
    expect(latest?.reason).toContain('Code anchors for Test automation design');
  });

  it('Scenario: The rubric shows the anchors; a competency the recruiter wrote has none', async () => {
    const anchors = await anchorsOf(demo, qaVersion);
    expect(anchors.map((a) => a.name)).toEqual([TAD]);
    expect(anchors[0]?.anchors[1]).toEqual(LEVEL_1);
    expect(anchors[0]?.anchors[3]).toHaveLength(4);
    expect(anchors[0]?.anchors[5]).toHaveLength(4);
    expect(anchors[0]?.competencyId).toMatch(/^[0-9a-f-]{36}$/);
  });

  // SAFETY: mutation check: validCodeAnchors skipped in publishDraft -> this test failed (published)
  it.each([
    ['have no level 5', { [TAD]: { 1: LEVEL_1, 3: ['Asserts behaviour'] } }],
    ['have an empty level 1 list', { [TAD]: { 1: [], 3: ['Asserts behaviour'], 5: ['Catches planted bugs'] } }],
    ['have a 260-character statement', { [TAD]: { 1: LEVEL_1, 3: ['x'.repeat(260)], 5: ['Catches planted bugs'] } }],
  ])(
    'Scenario Outline: An invalid catalogue draft whose anchors %s is refused at publish',
    async (_problem, anchors) => {
      await editor.openDraft(PIA);
      try {
        await setDraftAnchors(anchors);
        const published = editor.publishDraft(PIA, { ...(await draftAt()), reason: 'Change the code anchors' });
        expect(
          await published.then(
            () => 'published',
            (error: unknown) => (error instanceof CatalogueError ? error.code : Promise.reject(error)),
          ),
        ).toBe('code_anchors');
      } finally {
        await editor.discardDraft(PIA, await draftAt());
      }
    },
  );

  it('Scenario: Anchors come from the version the rubric was seeded from', async () => {
    const saveNext = () =>
      as(ALEX, demo, (ctx) =>
        jobs.saveRubric(ctx, qaJob, {
          successStatement: 'Ships reliable suites.',
          competencies: [competency(TAD, 50), competency('Stakeholder communication', 50)],
        }),
      );
    // A draft opened on version 2, before version 3 is published.
    const next = await saveNext();
    // Version 3 changes the level 3 anchor, published through the editor after a passed eval.
    await editor.openDraft(PIA);
    await setDraftAnchors({ [TAD]: { 1: LEVEL_1, 3: ['Changed level 3'], 5: ['Catches planted bugs'] } });
    await editor.requestEval(PIA, await draftAt());
    await admin.execute(sql`update jobs.catalogue_eval_run set status = 'passed', finished_at = ${NOW.toISOString()},
      tokens = 100, result = '{"uncovered":[],"tasks":[]}'::jsonb where status = 'running'`);
    await editor.publishDraft(PIA, { ...(await draftAt()), reason: 'Change the level 3 code anchor' });

    expect((await anchorsOf(demo, qaVersion))[0]?.anchors[3]).toHaveLength(4);
    expect((await anchorsOf(demo, next.id))[0]?.anchors[3]).toHaveLength(4);
    // Saving the open draft again checks it against version 3, so it is seeded from version 3.
    // SAFETY: mutation check: dropped catalogueVersion from the in-place save -> this test failed (still version 2)
    expect((await saveNext()).id).toBe(next.id);
    expect((await anchorsOf(demo, next.id))[0]?.anchors[3]).toEqual(['Changed level 3']);
    expect((await anchorsOf(demo, qaVersion))[0]?.anchors[3]).not.toEqual(['Changed level 3']);
  });

  // SAFETY: mutation check: dropped policy rubric_version_job_scope -> still refused (visibleJob); also replaced
  // visibleJob in codeAnchorsFor with no check -> this test failed (anchors returned). Refused as not found, as getJob is.
  it('Scenario: The read is job-scoped', async () => {
    expect(await refusal(anchorsOf(demo, qaVersion, RAMI))).toBe('not_found');
  });

  // The raw select has no repository filter: row-level security alone hides the other workspace's version.
  // SAFETY: mutation check: removed the workspace filter from getVersion -> this test still passed (RLS blocks it)
  it("Scenario: Other workspaces' rubrics are invisible at both layers", async () => {
    expect(await refusal(anchorsOf(meridian, qaVersion, MAYA))).toBe('not_found');
    const rows = await as(MAYA, meridian, async ({ tx }) => [
      ...(await tx.execute(sql`select id from jobs.rubric_version where id = ${qaVersion}`)),
    ]);
    expect(rows).toEqual([]);
  });
});
