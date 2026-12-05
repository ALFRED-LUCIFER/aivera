import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { assess } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { CandidateError } from '@credalent/candidates';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, type Db } from '@credalent/db';
import { createDecisions } from '@credalent/decisions/composition';
import { createEvidence, readJobEvidenceAsSystem } from '@credalent/evidence/composition';
import { formatMetric, type RoleEvidence } from '@credalent/insights';
import { createInsights } from '@credalent/insights/composition';
import { IntakeError } from '@credalent/intake';
import {
  createApplicationReads,
  createCandidateJobResolver,
  createIntake,
  findApplication,
} from '@credalent/intake/composition';
import { InterviewError } from '@credalent/interviews';
import { createInterviews } from '@credalent/interviews/composition';
import { createIdentity } from '@credalent/identity/composition';
import { JobError } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { SeedAdminEmailInvalid, seedDemo, SEED_ISSUER } from '@credalent/seed';
import { CANDIDATES, EVIDENCE, INDUSTRY_JOBS, PACK } from '@credalent/seed/cast';
import { ForbiddenError, WorkspaceError } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P0-031 acceptance scenarios against real PostgreSQL. The seed connects as the non-owner aivera_app role, as
// `pnpm db:seed` does; `admin` (the container's superuser) reads every row past row-level security to check.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
// 09:00 on 18 Nov in the Gulf: the Interviews artboard's "today".
const NOW = new Date('2026-11-18T05:00:00.000Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

/** Every row the seed can write, in a stable order, to compare runs. */
const snapshot = async () => {
  const tables = [
    'identity.user',
    'identity.sign_in_method',
    'workspaces.workspace',
    'workspaces.member',
    'workspaces.active_workspace',
    'workspaces.job_grant',
    'candidates.person',
    'candidates.person_identifier',
    'jobs.job',
    'jobs.rubric_version',
    'jobs.competency',
    'jobs.public_job',
    'jobs.outbox',
    'evidence.source',
    'evidence.item',
    'evidence.outbox',
    'intake.application',
    'intake.application_source',
    'intake.outbox',
    'interviews.interview',
    'interviews.outbox',
    'evidence.competency_link',
    'assessment.result',
    'decisions.pack',
    'decisions.pack_member',
    'decisions.decision',
    'decisions.outbox',
    'notifications.outbox',
    'insights.interview',
    'insights.pack',
    'insights.shortlist_decision',
    'audit.entry',
  ];
  const rows: Record<string, unknown[]> = {};
  for (const t of tables)
    rows[t] = [...(await admin.execute(sql.raw(`select to_jsonb(t) as r from ${t} t order by to_jsonb(t)::text`)))];
  return rows;
};

const count = async (query: SQL) => Number((await admin.execute<{ n: string }>(query))[0]?.n);

// AIV-P2-089: the modules as the web app wires them (the ranking lists current applicants only).
const modules = () => {
  const audit = createAudit(app);
  const workspaces = createWorkspaces(app, audit);
  const jobs = createJobs(workspaces, audit);
  const assessment = createAssessment(
    workspaces,
    audit,
    jobs,
    undefined,
    undefined,
    createApplicationReads().candidatesForJob,
  );
  return { workspaces, jobs, assessment, evidence: createEvidence(workspaces, audit) };
};
const userIdOf = async (email: string) => {
  const [user] = await admin.execute<{ id: string }>(sql`select id from identity.user where email = ${email}`);
  if (!user) throw new Error(`the seed created ${email}`);
  return user.id;
};
// AIV-P2-089: the purges refuse a real workspace, and the decisions purge refuses in the database too.
const demoWorkspace = async () => {
  const [ws] = await admin.execute<{ id: string }>(
    sql`select id from workspaces.workspace where synthetic and name = 'Meridian Talent'`,
  );
  if (!ws) throw new Error('the seed left one demo workspace');
  return ws.id;
};
/** Runs `query` as aivera_app in `workspace`'s row-level security scope, as the repositories do. */
const asApp = (workspace: string, query: SQL) =>
  app.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${workspace}, true)`);
    return tx.execute(query);
  });

/** The value dashboard of the demo workspace as the recruiter reads it, and the packs still waiting. */
const dashboardOf = async (workspaceId: string) => {
  const audit = createAudit(app);
  const workspaces = createWorkspaces(app, audit);
  const jobs = createJobs(workspaces, audit);
  const assessment = createAssessment(
    workspaces,
    audit,
    jobs,
    undefined,
    createCandidateJobResolver(jobs),
    createApplicationReads().candidatesForJob,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    readJobEvidenceAsSystem,
  );
  // As apps/web/src/server/insights.ts composes it.
  const insights = createInsights(workspaces, audit, async (ctx) => {
    const roles: RoleEvidence[] = [];
    for (const job of (await jobs.listJobsForDesk(ctx)).filter((j) => j.stage !== 'closed' && j.rubric.approved)) {
      const matrix = await assessment.evidenceByCompetency(ctx, job.id);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, job.id);
      if (matrix.status !== 'ranked' || rubric?.id !== matrix.rubricVersionId) continue;
      roles.push({
        jobId: job.id,
        jobTitle: job.title,
        competencies: rubric.competencies.map((c) => ({ id: c.id, name: c.name, weightPercent: c.weightPercent })),
        ranked: matrix.rows,
      });
    }
    return roles;
  });
  const decisions = createDecisions(workspaces, jobs, assessment, audit);
  return workspaces.withWorkspace({ userId: await userIdOf('ap@example.com') }, workspaceId, async (ctx) => {
    const waiting: string[] = [];
    for (const job of await jobs.listJobsForDesk(ctx))
      for (const pack of await decisions.listPacks(ctx, job.id))
        if (pack.status === 'ready') waiting.push(`${job.title}: ${pack.name}`);
    return { dashboard: await insights.getDashboard(ctx), waiting };
  });
};

/** The workspace's jobs and rubric versions without ids or creation times, to compare a reseed with the seed. */
const facts = (id: string) =>
  admin.execute(sql`select j.title, j.stage, j.synthetic, v.version, v.status, v.approved_at, v.change_note,
      v.success_statement from jobs.job j join jobs.rubric_version v on v.job_id = j.id
      where j.workspace_id = ${id} order by j.title, v.version`);
/** Every row of `id` across the seeded tables, to show a seed leaves another workspace alone. */
const rowsOf = async (id: string) =>
  Object.fromEntries(
    Object.entries(await snapshot()).map(([t, rows]) => [
      t,
      rows.filter((r) => (r as { r: { workspace_id?: string } }).r.workspace_id === id),
    ]),
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  // One connection, as the CLI opens: a read on `app` inside a transaction would wait forever (AIV-P1-094).
  app = createDb(urlFor('aivera_app'), { max: 1 });
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Production is refused', () => {
  it.each(['prod', 'pilot', 'production', undefined])('APP_ENV %s writes nothing', async (appEnv) => {
    const before = await snapshot();
    await expect(seedDemo(app, { appEnv })).rejects.toThrow('Seeding is not allowed in production');
    expect(await snapshot()).toEqual(before);
  });

  it('the CLI exits non-zero with the message', () => {
    const cli = join(import.meta.dirname, '..', '..', '..', 'tools', 'seed', 'src', 'cli.ts');
    try {
      execFileSync(process.execPath, [cli], {
        env: { ...process.env, APP_ENV: 'prod', DATABASE_URL: urlFor('aivera_app') },
        stdio: 'pipe',
      });
      expect.unreachable();
    } catch (error) {
      expect((error as { status: number }).status).toBe(1);
      expect(String((error as { stderr: Buffer }).stderr)).toContain('Seeding is not allowed in production');
    }
  });
});

// AIV-P0-931: on the empty database, before the first seed, so any write before validation would leave a row.
describe('Scenario Outline: An invalid SEED_ADMIN_EMAILS entry is refused before anything is written', () => {
  // SAFETY: mutation check: moved parseAdminEmails to just after createWorkspace in seedDemo -> both rows failed
  it.each([
    ['not-an-email', 1],
    ['owner@example.com,not-an-email', 2],
  ])('"%s" names entry %i and leaves no workspace, user or membership', async (adminEmails, position) => {
    const error = await seedDemo(app, { appEnv: 'local', adminEmails }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SeedAdminEmailInvalid);
    expect((error as Error).message).toContain(`entry ${position}`);
    expect((error as Error).message).not.toContain('not-an-email');
    for (const table of ['workspaces.workspace', 'identity.user', 'workspaces.member'])
      expect(await count(sql.raw(`select count(*) as n from ${table}`))).toBe(0);
  });
});

describe('Scenario: Seeding a fresh database', () => {
  let workspaceId: string;
  // Scenario: Seeding a fresh database finishes (exits within 60 seconds); a hang fails here, not in CI's job timeout.
  // SAFETY: mutation check: read the catalogue inside withWorkspace again -> this hook timed out
  beforeAll(async () => {
    workspaceId = await seedDemo(app, { appEnv: 'local', now: NOW });
  }, 60_000);

  it('creates a synthetic workspace with the recruiter as admin and 5 hiring owners', async () => {
    const [ws] = await admin.execute<{ name: string; synthetic: boolean }>(
      sql`select name, synthetic from workspaces.workspace where id = ${workspaceId}`,
    );
    expect(ws).toEqual({ name: 'Meridian Talent', synthetic: true });
    const members = await admin.execute<{ role: string; email: string; status: string; title: string | null }>(sql`
      select m.role, u.email, m.status, m.title from workspaces.member m join identity.user u on u.id = m.user_id
      where m.workspace_id = ${workspaceId} order by m.role, u.email`);
    // AIV-P2-002: each hiring owner carries their title (personas.md), which the Interviews list names them by.
    expect([...members]).toEqual([
      { role: 'admin', email: 'ap@example.com', status: 'active', title: null },
      ...[
        ['cpo.payments', 'CPO, Payments'],
        ['design.director', 'Design Director'],
        ['head.engineering', 'Head of Engineering'],
        ['head.quality', 'Head of Quality'],
        ['vp.engineering', 'VP Engineering'],
      ].map(([k, title]) => ({ role: 'hiring_owner', email: `${k}@example.com`, status: 'active', title })),
    ]);
  });

  it('every person is synthetic and on example.com, and Sara is among the 24 candidates', async () => {
    const people = await admin.execute<{ display_name: string; synthetic: boolean; emails: string[] }>(
      sql`select display_name, synthetic, emails from candidates.person where workspace_id = ${workspaceId}`,
    );
    expect(people).toHaveLength(24);
    expect(people.map((p) => p.display_name)).toEqual(
      expect.arrayContaining(['Sara Al Qahtani', 'Arjun Menon', 'Huda Al Mansoori', 'Daniel Novak', 'Rana Malik']),
    );
    for (const p of people) {
      expect(p.synthetic).toBe(true);
      expect(p.emails.every((e) => e.endsWith('@example.com'))).toBe(true);
    }
    const users = await admin.execute<{ email: string }>(sql`
      select u.email from identity.user u join identity.sign_in_method s on s.user_id = u.id
      where s.issuer = ${SEED_ISSUER}`);
    expect(users).toHaveLength(6);
    expect(users.every((u) => u.email.endsWith('@example.com'))).toBe(true);
  });

  it("AIV-P1-024: records Sara's, Arjun's, Huda's and Rana's evidence, every source and item synthetic", async () => {
    const rows = await admin.execute<{ name: string; items: string; strong: string; synthetic: boolean }>(sql`
      select p.display_name as name, count(*) as items, count(*) filter (where i.strength = 'strong') as strong,
        bool_and(i.synthetic and s.synthetic) as synthetic
      from evidence.item i join evidence.source s on s.id = i.source_id join candidates.person p on p.id = i.candidate_id
      where i.workspace_id = ${workspaceId} and s.label <> 'Work sample' group by p.display_name order by p.display_name`);
    expect([...rows]).toEqual([
      { name: 'Arjun Menon', items: '5', strong: '1', synthetic: true },
      { name: 'Huda Al Mansoori', items: '6', strong: '2', synthetic: true },
      { name: 'Rana Malik', items: '4', strong: '1', synthetic: true },
      { name: 'Sara Al Qahtani', items: '6', strong: '2', synthetic: true },
    ]);
    const [source] = await admin.execute<{ check_method: string; checked: string }>(sql`select check_method,
      to_char(checked_at at time zone 'UTC', 'YYYY-MM-DD') as checked from evidence.source
      where workspace_id = ${workspaceId} and label = 'llm-eval-harness'`);
    expect(source).toEqual({ check_method: 'Commit history', checked: '2026-11-12' });
  });

  const personIdOf = async (name: string) => {
    const [p] = await admin.execute<{ id: string }>(
      sql`select id from candidates.person where workspace_id = ${workspaceId} and display_name = ${name}`,
    );
    if (!p) throw new Error(`the seed created ${name}`);
    return p.id;
  };
  /** As Ayesha Perera: the Senior AI Engineer rubric, each assessed candidate's items and latest result, the ranking. */
  const seniorAi = async () => {
    const { workspaces, jobs, assessment, evidence } = modules();
    return workspaces.withWorkspace({ userId: await userIdOf('ap@example.com') }, workspaceId, async (ctx) => {
      const job = (await jobs.listJobs(ctx)).find((j) => j.title === 'Senior AI Engineer');
      const rubric = job && (await createApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, job.id));
      if (!job || !rubric) throw new Error('the seed approved Senior AI Engineer');
      const candidates = [];
      for (const name of new Set(EVIDENCE.map((e) => e.candidate))) {
        const id = await personIdOf(name);
        const items = await evidence.listEvidenceForCandidate(ctx, id, job.id);
        candidates.push({ name, id, items, latest: await assessment.getLatestAssessment(ctx, id, job.id) });
      }
      return { rubric, candidates, ranking: await assessment.listRanking(ctx, job.id) };
    });
  };

  describe('Scenario: The design candidates are assessed on the approved rubric (AIV-P2-089)', () => {
    it('every score is assess() over the stored links on rubric version 2: Sara 75 up to 100, Arjun 70 up to 85', async () => {
      const { rubric, candidates } = await seniorAi();
      expect(await count(sql`select version as n from jobs.rubric_version where id = ${rubric.id}`)).toBe(2);
      for (const c of candidates) {
        const links = c.items.flatMap((i) =>
          i.competencies.map((l) => ({
            itemId: i.id,
            competencyId: l.competencyId,
            level: l.level,
            strength: i.strength,
            provenance: i.provenance,
          })),
        );
        expect(links, c.name).toHaveLength(c.items.length);
        const computed = assess({ versionId: rubric.id, competencies: rubric.competencies }, links);
        expect(c.latest, c.name).toMatchObject({
          rubricVersionId: rubric.id,
          backedScore: computed.backedScore,
          upperBound: computed.upperBound,
        });
      }
      const scores = Object.fromEntries(candidates.map((c) => [c.name, [c.latest?.backedScore, c.latest?.upperBound]]));
      expect(scores).toMatchObject({ 'Sara Al Qahtani': [75, 100], 'Arjun Menon': [70, 85] });
      // The four design candidates and the 36 of the ranked cohorts (AIV-P2-026).
      expect(await count(sql`select count(*) as n from assessment.result where workspace_id = ${workspaceId}`)).toBe(
        40,
      );
    });

    it('each stored result has one "score.changed" entry with Ayesha Perera as the actor', async () => {
      const ayesha = await userIdOf('ap@example.com');
      const entries = await admin.execute<{ actor_type: string; actor_id: string; subject_id: string }>(sql`select
        actor_type, actor_id, subject_id from audit.entry where workspace_id = ${workspaceId} and action = 'score.changed'`);
      const ids = await Promise.all([...new Set(EVIDENCE.map((e) => e.candidate))].map(personIdOf));
      const design = [...entries].filter((e) => ids.includes(e.subject_id));
      expect(design.map((e) => e.subject_id).toSorted()).toEqual(ids.toSorted());
      expect(entries.every((e) => e.actor_type === 'user' && e.actor_id === ayesha)).toBe(true);
    });

    // SAFETY: mutation check: made Sara's CV cost line provenance 'corroborated' in cast.ts -> this test failed
    it('Scenario: A claim counts zero in the seeded score: Cost and reliability is proven 0 and only widens her range', async () => {
      const { rubric, candidates } = await seniorAi();
      const sara = candidates.find((c) => c.name === 'Sara Al Qahtani');
      const cost = rubric.competencies.find((c) => c.name === 'Cost and reliability');
      const claim = sara?.items.find((i) => i.excerpt.startsWith('Reduced cost per request by 40%'));
      expect(claim?.provenance).toBe('claim');
      expect(claim?.competencies).toEqual([expect.objectContaining({ competencyId: cost?.id, level: 4 })]);
      expect(sara?.latest?.competencies.find((c) => c.competencyId === cost?.id)).toMatchObject({
        proven: { level: 0, itemIds: [] },
        claimedLevel: 4,
        claimItemIds: [claim?.id],
      });
      expect(sara?.latest?.upperBound).toBeGreaterThan(sara?.latest?.backedScore ?? 100);
    });
  });

  describe('Scenario: The Round 2 shortlist pack is seeded with snapshots (AIV-P2-089)', () => {
    // SAFETY: mutation check: had the seed call decisions.recordDecisions on the new pack -> this test failed
    it('one pack on rubric version 2 by Ayesha Perera on 17 Nov 2026, members in order with their latest scores, no decision', async () => {
      const { rubric, candidates } = await seniorAi();
      const packs = await admin.execute(sql`
        select name, rubric_version_id, prepared_by, to_char(prepared_at at time zone 'UTC', 'YYYY-MM-DD') as prepared,
          status, synthetic from decisions.pack where workspace_id = ${workspaceId} and status = 'ready'`);
      expect([...packs]).toEqual([
        {
          name: 'Round 2 shortlist: Senior AI Engineer',
          rubric_version_id: rubric.id,
          prepared_by: await userIdOf('ap@example.com'),
          prepared: '2026-11-17',
          status: 'ready',
          synthetic: true,
        },
      ]);
      const members = await admin.execute(sql`
        select m.candidate_id, m.assessment_id, m.backed_score, m.upper_bound from decisions.pack_member m
        join decisions.pack p on p.id = m.pack_id
        where m.workspace_id = ${workspaceId} and p.status = 'ready' order by m.position`);
      expect([...members]).toEqual(
        PACK.members.map((name) => {
          const latest = candidates.find((c) => c.name === name)?.latest;
          return {
            candidate_id: latest?.candidateId,
            assessment_id: latest?.id,
            backed_score: latest?.backedScore,
            upper_bound: latest?.upperBound,
          };
        }),
      );
      // Nobody decided this pack; the four others' nine members are decided (AIV-P2-026).
      expect(
        await count(sql`select count(*) as n from decisions.decision d join decisions.pack p on p.id = d.pack_id
          where d.workspace_id = ${workspaceId} and p.status = 'ready'`),
      ).toBe(0);
    });

    it('every application stays at its seeded stage, and no notification is in any outbox', async () => {
      const stages = await admin.execute(sql`select stage, count(*) as n
        from intake.application where workspace_id = ${workspaceId} group by stage order by stage`);
      expect([...stages]).toEqual([
        { stage: 'interview', n: '5' },
        { stage: 'new', n: '35' },
      ]);
      expect(await count(sql`select count(*) as n from notifications.outbox`)).toBe(0);
    });
  });

  describe('Scenario: The ranking and the profile show the seeded scores (AIV-P2-089)', () => {
    it('Sara ranks first at 75 up to 100 and the other three are listed below her; her profile reads the same result', async () => {
      const { ranking, candidates } = await seniorAi();
      if (ranking.status !== 'ranked') throw new Error('the job is ranked');
      const nameOf = (id: string) => candidates.find((c) => c.id === id)?.name;
      // The six cohort candidates (AIV-P2-026) rank below them, at 34 or less. Huda ties Arjun on the backed score and
      // ranks above him on the claim range (AIV-P1-271).
      expect(ranking.rows.slice(0, 4).map((r) => [r.rank, nameOf(r.candidateId), r.backedScore, r.upperBound])).toEqual(
        [
          [1, 'Sara Al Qahtani', 75, 100],
          [2, 'Huda Al Mansoori', 70, 100],
          [3, 'Arjun Menon', 70, 85],
          [4, 'Rana Malik', 35, 54],
        ],
      );
      const sara = candidates.find((c) => c.name === 'Sara Al Qahtani');
      expect([sara?.latest?.backedScore, sara?.latest?.upperBound]).toEqual([75, 100]);
    });
  });

  // SAFETY: mutation check: removed authorize(ctx, 'workspace.settings') in purgeSyntheticApplications -> this test failed (resolved)
  // SAFETY: mutation check: removed authorize(ctx, 'workspace.settings') in purgeSyntheticInterviews -> this test failed (resolved)
  // SAFETY: mutation check: removed authorize(ctx, 'workspace.settings') in purgeSyntheticPacks -> this test failed (resolved)
  // SAFETY: mutation check: removed authorize(ctx, 'workspace.settings') in purgeSyntheticAssessments -> this test failed (resolved)
  it('only an admin may purge the demo applications, interviews, scores and packs: a hiring owner is refused, deleting nothing', async () => {
    const audit = createAudit(app);
    const workspaces = createWorkspaces(app, audit);
    const jobs = createJobs(workspaces, audit);
    const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
    const interviews = createInterviews(workspaces, jobs, createApprovedRubricReads().approvedRubric, findApplication);
    const assessment = createAssessment(workspaces, audit, jobs);
    const decisions = createDecisions(workspaces, jobs, assessment, audit);
    const [cpo] = await admin.execute<{ id: string }>(
      sql`select id from identity.user where email = 'cpo.payments@example.com'`,
    );
    if (!cpo) throw new Error('the seed created Camille Fares');
    const asOwner = <T>(fn: Parameters<typeof workspaces.withWorkspace<T>>[2]) =>
      workspaces.withWorkspace({ userId: cpo.id }, workspaceId, fn);
    await expect(asOwner((ctx) => intake.purgeSyntheticApplications(ctx))).rejects.toThrow(ForbiddenError);
    await expect(asOwner((ctx) => interviews.purgeSyntheticInterviews(ctx))).rejects.toThrow(ForbiddenError);
    await expect(asOwner((ctx) => decisions.purgeSyntheticPacks(ctx))).rejects.toThrow(ForbiddenError);
    await expect(asOwner((ctx) => assessment.purgeSyntheticAssessments(ctx))).rejects.toThrow(ForbiddenError);
    expect(await count(sql`select count(*) as n from assessment.result where workspace_id = ${workspaceId}`)).toBe(40);
    expect(await count(sql`select count(*) as n from decisions.pack_member where workspace_id = ${workspaceId}`)).toBe(
      12,
    );
    expect(await count(sql`select count(*) as n from intake.application where workspace_id = ${workspaceId}`)).toBe(40);
    expect(await count(sql`select count(*) as n from interviews.interview where workspace_id = ${workspaceId}`)).toBe(
      5,
    );
  });

  it("AIV-P2-001: seeds the Interviews artboard's five ongoing interviews, each on its candidate's application", async () => {
    // The join on the application proves each interview's job and candidate are its application's.
    const rows = await admin.execute(sql`select p.display_name as candidate, j.title as job, i.round, i.status,
        to_char(i.scheduled_at at time zone 'Asia/Dubai', 'DD Mon HH24:MI') as at, u.email as interviewer,
        (select array_agg(c.name order by c.position) from jobs.competency c where c.id = any(i.competency_ids)) as tests
      from interviews.interview i
      join intake.application a on a.id = i.application_id and a.job_id = i.job_id and a.person_id = i.candidate_id
      join candidates.person p on p.id = i.candidate_id join jobs.job j on j.id = i.job_id
      join identity.user u on u.id = i.interviewer_user_id
      where i.workspace_id = ${workspaceId} order by i.scheduled_at`);
    const pm = 'Senior Product Manager, Payments';
    expect([...rows].map((r) => Object.values(r))).toEqual([
      // Stored as scheduled: "Scorecard due" is computed from the time, never written.
      [
        'Daniel Novak',
        'Senior AI Engineer',
        1,
        'scheduled',
        '17 Nov 14:00',
        'ap@example.com',
        ['Retrieval and evaluation', 'Cost and reliability'],
      ],
      ['Anjali Iyer', pm, 1, 'scheduled', '19 Nov 11:00', 'ap@example.com', ['Working with engineering and design']],
      [
        'Priya Nair',
        'Senior AI Engineer',
        1,
        'scheduled',
        '20 Nov 10:30',
        'ap@example.com',
        ['LLM systems in production'],
      ],
      ['Rana Khoury', pm, 1, 'scheduled', '20 Nov 15:00', 'ap@example.com', ['Outcomes with metrics']],
      ['Karim Nasser', pm, 2, 'scheduled', '21 Nov 11:00', 'cpo.payments@example.com', ['Prioritisation']],
    ]);
    // The applications reuse the cast's people: still 24, and no arrival carries a batch for the worker to read.
    // Forty: ten ranked on each of the four approved jobs (the five interviews' and the four assessed Senior AI
    // Engineer candidates' among them, AIV-P2-089, AIV-P2-026).
    expect(await count(sql`select count(*) as n from intake.application where workspace_id = ${workspaceId}`)).toBe(40);
    expect(
      await count(sql`select count(*) as n from intake.application_source where workspace_id = ${workspaceId}
        and batch_id is null`),
    ).toBe(40);
    expect(await count(sql`select count(*) as n from candidates.person where workspace_id = ${workspaceId}`)).toBe(24);
  });

  // AIV-P2-002: the Interviews list's query on the seed, on its day (18 Nov), through the contract the page calls.
  it("AIV-P2-002: lists 5 ongoing and 0 completed for the recruiter, and a hiring owner only her job's", async () => {
    const audit = createAudit(app);
    const workspaces = createWorkspaces(app, audit);
    const jobs = createJobs(workspaces, audit);
    const interviews = createInterviews(
      workspaces,
      jobs,
      createApprovedRubricReads().approvedRubric,
      findApplication,
      () => NOW,
    );
    const idOf = async (email: string) => {
      const [user] = await admin.execute<{ id: string }>(sql`select id from identity.user where email = ${email}`);
      if (!user) throw new Error(`the seed created ${email}`);
      return user.id;
    };
    const listsFor = async (userId: string) =>
      workspaces.withWorkspace({ userId }, workspaceId, async (ctx) => ({
        ongoing: await interviews.listInterviews(ctx, 'ongoing'),
        completed: await interviews.listInterviews(ctx, 'completed'),
      }));
    const recruiter = await idOf('ap@example.com');
    const seen = await listsFor(recruiter);
    // Soonest first, with the status to show on 18 Nov: Daniel's 17 Nov interview has its scorecard due.
    expect(seen.ongoing.map((i) => i.status)).toEqual([
      'scorecard_due',
      'scheduled',
      'scheduled',
      'scheduled',
      'scheduled',
    ]);
    expect(seen.completed).toEqual([]);
    // Camille Fares is granted Senior Product Manager, Payments only: its three interviews, not the two of Senior AI Engineer.
    const owners = await listsFor(await idOf('cpo.payments@example.com'));
    expect(owners.ongoing).toHaveLength(3);
    expect(new Set(owners.ongoing.map((i) => i.jobId)).size).toBe(1);

    // No contract completes an interview until the scorecard (AIV-P2-004), so one is completed past the module here,
    // then put back: the lists follow the stored status.
    const [first] = seen.ongoing;
    if (!first) throw new Error('the seed created interviews');
    await admin.execute(sql`update interviews.interview set status = 'completed' where id = ${first.id}`);
    try {
      const after = await listsFor(recruiter);
      expect([after.ongoing.length, after.completed.map((i) => i.id)]).toEqual([4, [first.id]]);
    } finally {
      await admin.execute(sql`update interviews.interview set status = 'scheduled' where id = ${first.id}`);
    }
  });

  it('audits the workspace and every added member', async () => {
    const actions = await admin.execute<{ action: string; n: string }>(sql`
      select action, count(*) as n from audit.entry where workspace_id = ${workspaceId} group by action order by action`);
    expect([...actions]).toEqual([
      // The five demo interviews' applications, moved to `interview` as choosing for interview would (AIV-P1-114).
      { action: 'application.stage_changed', n: '5' },
      // AIV-P2-089: each seeded item linked at its cast level, then one result per assessed candidate and the pack.
      // AIV-P2-026: four packs decided by the recruiter (AIV-P1-217), nine decisions.
      { action: 'decision.recorded', n: '9' },
      { action: 'evidence.level_changed', n: '21' },
      { action: 'job_access.granted', n: '10' },
      { action: 'job.created', n: '10' },
      { action: 'job.stage_changed', n: '4' },
      { action: 'member.added', n: '5' },
      { action: 'pack.created', n: '5' },
      { action: 'pack.member_added', n: '12' },
      { action: 'rubric.approved', n: '5' },
      { action: 'rubric.saved', n: '6' },
      { action: 'rubric.submitted', n: '5' },
      { action: 'score.changed', n: '40' },
      { action: 'workspace.created', n: '1' },
    ]);
  });

  // AIV-P2-026, AIV-P2-027: the Gherkin figures, from the demo workspace as seeded, read as the value dashboard reads
  // them: the app's composition of the jobs and assessment contracts for evidence coverage and thin evidence.
  describe('Scenario: The value dashboard reads the seeded workspace (AIV-P2-026, AIV-P2-027)', () => {
    // SAFETY: mutation check: emptied the seed's pack and decision projection loop -> this test failed (no time to decision)
    it('AIV-P2-026: the five supporting metrics read as the Gherkin table does', async () => {
      const { dashboard: d } = await dashboardOf(workspaceId);
      const row = (key: string) => {
        const reading = d.supporting.find((r) => r.key === key);
        if (!reading) throw new Error(`no row ${key}`);
        return reading;
      };
      const rate = row('shortlist_acceptance_rate');
      expect(formatMetric('shortlist_acceptance_rate', rate.actual)).toBe('78%');
      expect(rate.actual).toMatchObject({ basis: 'observed', sample: { n: 7, of: 9 }, note: 'small_sample' });
      // "Review the 2 declined": nobody is on hold in the seed, and a held candidate would not be counted (insights.test.ts).
      expect(d.declined).toBe(2);
      const coverage = row('evidence_coverage');
      expect(formatMetric('evidence_coverage', coverage.actual)).toBe('64%');
      expect(coverage.actual).toMatchObject({ basis: 'observed', sample: { n: 4, of: 4 } });
      const time = row('time_to_decision');
      expect(formatMetric('time_to_decision', time.actual)).toBe('6 days');
      expect(time.actual).toMatchObject({ basis: 'observed', sample: { n: 4, of: 4 } });
      expect(time.baseline).toEqual({ basis: 'not_yet_available', value: null });
      for (const [key, projection, baseline] of [
        ['candidates_interviewed_per_completed_hire', 3.8, 8],
        ['hiring_manager_hours_per_hire', 7, 24],
      ] as const) {
        const reading = row(key);
        expect(reading.actual).toEqual({ basis: 'not_yet_available', value: null });
        expect(reading.projection).toMatchObject({ basis: 'projection' });
        expect(reading.projection.value).toBeCloseTo(projection);
        expect(reading.baseline.value).toBe(baseline);
      }
    });

    it("AIV-P2-026: exactly one decision pack is waiting, the Senior AI Engineer's Round 2 shortlist", async () => {
      expect((await dashboardOf(workspaceId)).waiting).toEqual([
        'Senior AI Engineer: Round 2 shortlist: Senior AI Engineer',
      ]);
    });

    it('AIV-P2-027: thin evidence lists the three competencies, fewest backed first', async () => {
      const { thin } = (await dashboardOf(workspaceId)).dashboard;
      expect(thin.map((c) => [c.name, c.jobTitle, c.weightPercent, `${c.backed} of ${c.of}`])).toEqual([
        ['Arabic and bilingual NLP', 'Senior AI Engineer', 10, '2 of 10'],
        ['Cost and reliability', 'Senior AI Engineer', 15, '3 of 10'],
        ['Stakeholder communication', 'Senior Product Manager, Payments', 10, '3 of 10'],
      ]);
    });
  });

  // AIV-P2-027: what the overview's "Needs a human decision" and "Active jobs" read, through the contracts the page calls,
  // on the seed's day (18 Nov). The page's copy is proven on fixtures (ValueDashboard.test.tsx).
  describe('Scenario: Decisions waiting and active jobs on the seeded workspace (AIV-P2-027)', () => {
    it("Decisions waiting: the Round 2 shortlist, Daniel Novak's Round 1 scorecard, the Senior Product Designer's rubric of 6 competencies", async () => {
      const audit = createAudit(app);
      const workspaces = createWorkspaces(app, audit);
      const jobs = createJobs(workspaces, audit);
      const interviews = createInterviews(
        workspaces,
        jobs,
        createApprovedRubricReads().approvedRubric,
        findApplication,
        () => NOW,
      );
      const names = new Map(
        [
          ...(await admin.execute<{
            id: string;
            name: string;
          }>(sql`select id, display_name as name from candidates.person
          where workspace_id = ${workspaceId}`)),
        ].map((p) => [p.id, p.name]),
      );
      const seen = await workspaces.withWorkspace(
        { userId: await userIdOf('ap@example.com') },
        workspaceId,
        async (ctx) => {
          const desk = await jobs.listJobsForDesk(ctx);
          const designer = desk.find((j) => j.title === 'Senior Product Designer');
          return {
            due: (await interviews.listInterviews(ctx, 'ongoing'))
              .filter((i) => i.status === 'scorecard_due')
              .map((i) => ({ round: i.round, candidate: names.get(i.candidateId) })),
            designer: designer && {
              approved: designer.rubric.approved,
              drafted: (await jobs.listRubricVersions(ctx, designer.id))?.[0]?.competencies.length,
            },
          };
        },
      );
      expect((await dashboardOf(workspaceId)).waiting).toEqual([
        'Senior AI Engineer: Round 2 shortlist: Senior AI Engineer',
      ]);
      // Exactly one scorecard is due, so the list holds no other.
      expect(seen.due).toEqual([{ round: 1, candidate: 'Daniel Novak' }]);
      expect(seen.designer).toEqual({ approved: false, drafted: 6 });
    });

    it('Active jobs: the newest 5 open jobs are the five design jobs, the Senior Product Designer at Defining rubric, 0 assessed, not approved', async () => {
      const audit = createAudit(app);
      const workspaces = createWorkspaces(app, audit);
      const jobs = createJobs(workspaces, audit);
      const assessment = createAssessment(workspaces, audit, jobs);
      const seen = await workspaces.withWorkspace(
        { userId: await userIdOf('ap@example.com') },
        workspaceId,
        async (ctx) => {
          const open = (await jobs.listJobsForDesk(ctx)).filter((j) => j.stage !== 'closed');
          const shown = open.toReversed().slice(0, 5);
          return {
            open: open.length,
            unapproved: open.filter((j) => !j.rubric.approved).length,
            shown: shown.map((j) => [j.title, j.stage, j.rubric.approved]),
            assessed: await assessment.countAssessed(
              ctx,
              shown.map((j) => j.id),
            ),
            designerId: shown.find((j) => j.title === 'Senior Product Designer')?.id ?? '',
          };
        },
      );
      // Ten open jobs in all (the industry jobs too): the panel shows the first five and "All jobs" opens the rest.
      expect(seen.open).toBe(10);
      expect(seen.shown).toEqual([
        ['Senior Product Designer', 'defining_rubric', false],
        ['QA Automation Engineer', 'collecting_evidence', true],
        ['Staff Backend Engineer', 'collecting_evidence', true],
        ['Senior AI Engineer', 'round_1', true],
        ['Senior Product Manager, Payments', 'round_1', true],
      ]);
      // "Approve the rubric" rows: the designer's and the five industry jobs' drafts.
      expect(seen.unapproved).toBe(6);
      expect(seen.assessed[seen.designerId]).toBe(0);
    });
  });

  // AIV-P1-065: the industry jobs.
  type Row = { title: string; synthetic: boolean; stage: string; version: number; status: string };
  const industryTitles = INDUSTRY_JOBS.map((j) => j.title);
  const jobsOf = () =>
    admin.execute<Row>(sql`select j.title, j.synthetic, j.stage, v.version, v.status from jobs.job j
      join jobs.rubric_version v on v.job_id = j.id where j.workspace_id = ${workspaceId}
      and j.title in ${industryTitles} order by j.title collate "C"`);
  const competenciesOf = (title: string) =>
    admin.execute<{
      name: string;
      origin: string;
      pack_key: string | null;
      pack_version: number | null;
      type: string;
      weight_percent: number;
      level_needed: number;
    }>(sql`select c.name, c.origin, c.pack_key, c.pack_version, c.type, c.weight_percent, c.level_needed
      from jobs.competency c join jobs.rubric_version v on v.id = c.rubric_version_id
      join jobs.job j on j.id = v.job_id where j.workspace_id = ${workspaceId} and j.title = ${title}
      order by c.position`);

  describe('Scenario: Five industry jobs are seeded', () => {
    it('adds the five industry jobs, each synthetic with a draft rubric v1 at "Defining rubric"', async () => {
      expect([...(await jobsOf())]).toEqual(
        [
          'Data Engineer, Marketplace',
          'Integration Engineer, Health Records',
          'QA Engineer, Payments',
          'SRE, Core Banking',
          'Senior Backend Engineer, Payments',
        ].map((title) => ({ title, synthetic: true, stage: 'defining_rubric', version: 1, status: 'draft' })),
      );
      expect(await competenciesOf('Senior Backend Engineer, Payments')).toContainEqual(
        expect.objectContaining({
          name: 'Idempotent payment APIs and retries',
          origin: 'domain_pack',
          pack_key: 'payments_fintech',
          pack_version: 2,
        }),
      );
    });

    it("grants each job's hiring owner, who is job-scoped, the job whose draft they approve", async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const jobs = createJobs(workspaces, createAudit(app));
      const [vp] = await admin.execute<{ id: string }>(
        sql`select id from identity.user where email = 'vp.engineering@example.com'`,
      );
      if (!vp) throw new Error('the seed created Vikram Deshmukh');
      const seen = await workspaces.withWorkspace({ userId: vp.id }, workspaceId, (ctx) => jobs.listJobs(ctx));
      expect(seen.map((j) => j.title).toSorted()).toEqual([
        'Data Engineer, Marketplace',
        'SRE, Core Banking',
        'Senior Backend Engineer, Payments',
        'Staff Backend Engineer',
      ]);
    });

    // Scenario Outline: Each industry job uses its pack and region.
    it.each([
      ['Integration Engineer, Health Records', 'healthcare', 'DHA NABIDH health information exchange'],
      ['Data Engineer, Marketplace', 'ecommerce_marketplaces', 'ZATCA e-invoicing (Fatoora)'],
      ['SRE, Core Banking', 'banking_islamic_finance', 'SAMA cyber security framework'],
      ['QA Engineer, Payments', 'payments_fintech', 'UPI and NPCI rules'],
    ])('%s has competencies from pack %s and the regional hint "%s"', async (title, pack, hint) => {
      const rows = await competenciesOf(title);
      const packed = rows.filter((c) => c.origin === 'domain_pack');
      expect(packed.length).toBeGreaterThan(1);
      expect(packed.every((c) => c.pack_key === pack && c.pack_version === 2)).toBe(true);
      expect(packed.map((c) => c.name)).toContain(hint);
    });

    it('Scenario: Rubrics are valid drafts: weights total 100, levels 1 to 5, every regional hint desirable', async () => {
      for (const { title } of await jobsOf()) {
        const rows = await competenciesOf(title);
        expect(
          rows.reduce((sum, c) => sum + c.weight_percent, 0),
          title,
        ).toBe(100);
        for (const c of rows) expect(c.level_needed >= 1 && c.level_needed <= 5, c.name).toBe(true);
        for (const c of rows.filter((r) => r.origin === 'domain_pack')) expect(c.type, c.name).toBe('desirable');
      }
    });
  });

  // AIV-P1-067: the design jobs, each rubric version with its approval and approver.
  const versionsOf = (title: string) =>
    admin.execute<{
      stage: string;
      version: number;
      status: string;
      approved_on: string | null;
      approver: string | null;
    }>(
      sql`select j.stage, v.version, v.status, to_char(v.approved_at, 'YYYY-MM-DD') as approved_on, u.display_name as approver
      from jobs.job j join jobs.rubric_version v on v.job_id = j.id left join identity.user u on u.id = v.approved_by
      where j.workspace_id = ${workspaceId} and j.title = ${title} order by v.version`,
    );

  describe('Scenario Outline: Design jobs are seeded at their stages and rubric versions', () => {
    it.each([
      ['Senior AI Engineer', 'round_1', 2, '2026-11-12', 'Hassan Barakat'],
      ['Senior Product Manager, Payments', 'round_1', 1, '2026-11-05', 'Camille Fares'],
      ['QA Automation Engineer', 'collecting_evidence', 1, '2026-11-09', 'Rashid Al Nuaimi'],
      ['Staff Backend Engineer', 'collecting_evidence', 1, '2026-11-10', 'Vikram Deshmukh'],
    ])('%s is at %s, rubric v%i approved on %s by %s', async (title, stage, version, approvedOn, owner) => {
      expect((await versionsOf(title)).at(-1)).toEqual({
        stage,
        version,
        status: 'approved',
        approved_on: approvedOn,
        approver: owner,
      });
      // Of the design jobs, the owner is granted this one only (Vikram Deshmukh and Hassan Barakat also own
      // industry jobs, AIV-P1-065).
      const granted = await admin.execute<{ title: string }>(sql`select j.title from workspaces.job_grant g
        join identity.user u on u.id = g.user_id join jobs.job j on j.id = g.job_id
        where g.workspace_id = ${workspaceId} and u.display_name = ${owner} and j.title not in ${industryTitles}`);
      expect(granted.map((g) => g.title)).toEqual([title]);
    });
  });

  it('Scenario: The designer job stays a draft, and the Senior AI Engineer version 1 is superseded', async () => {
    expect([...(await versionsOf('Senior Product Designer'))]).toEqual([
      { stage: 'defining_rubric', version: 1, status: 'draft', approved_on: null, approver: null },
    ]);
    expect((await versionsOf('Senior AI Engineer'))[0]).toMatchObject({
      version: 1,
      status: 'superseded',
      approved_on: '2026-11-05',
    });
  });

  it('every design rubric reads as the artboards do: evidence expected, level, type and a success statement', async () => {
    const empty = await admin.execute(sql`select c.name from jobs.competency c
      join jobs.rubric_version v on v.id = c.rubric_version_id join jobs.job j on j.id = v.job_id
      where j.workspace_id = ${workspaceId} and j.title not in ${industryTitles}
      and (btrim(c.evidence_expected) = '' or btrim(v.success_statement) = '')`);
    expect([...empty]).toEqual([]);
    // AIV-P1-094: no competency of any seeded job, industry jobs included, leaves "Evidence expected" blank.
    const blank =
      await admin.execute(sql`select c.name from jobs.competency c join jobs.job j on j.workspace_id = c.workspace_id
      join jobs.rubric_version v on v.id = c.rubric_version_id and v.job_id = j.id
      where j.workspace_id = ${workspaceId} and btrim(c.evidence_expected) = ''`);
    expect([...blank]).toEqual([]);
    // The Rubric artboard: version 2 with its change note, two rows suggested by Credalent, Arabic NLP desirable.
    const [v2] = await admin.execute<{ change_note: string; success_statement: string }>(sql`select v.change_note,
      v.success_statement from jobs.rubric_version v join jobs.job j on j.id = v.job_id
      where j.workspace_id = ${workspaceId} and j.title = 'Senior AI Engineer' and v.version = 2`);
    expect(v2?.change_note).toBe('Product judgement raised from 10% to 15%; Arabic NLP changed to desirable.');
    expect(v2?.success_statement).toMatch(/^A bilingual assistant that answers merchant questions/);
    const rows = await admin.execute(sql`select c.name, c.weight_percent, c.level_needed, c.type, c.origin
      from jobs.competency c join jobs.rubric_version v on v.id = c.rubric_version_id join jobs.job j on j.id = v.job_id
      where j.workspace_id = ${workspaceId} and j.title = 'Senior AI Engineer' and v.version = 2 order by c.position`);
    expect([...rows]).toEqual(
      [
        ['LLM systems in production', 25, 4, 'mandatory', 'from_description'],
        ['Retrieval and evaluation', 20, 4, 'mandatory', 'from_description'],
        ['Python service engineering', 15, 3, 'mandatory', 'from_description'],
        ['Cost and reliability', 15, 2, 'desirable', 'from_description'],
        ['Arabic and bilingual NLP', 10, 2, 'desirable', 'suggested_by_aivera'],
        ['Product judgement', 15, 3, 'mandatory', 'suggested_by_aivera'],
      ].map(([name, weight_percent, level_needed, type, origin]) => ({
        name,
        weight_percent,
        level_needed,
        type,
        origin,
      })),
    );
  });

  it('Scenario: Every approval is audited as a person decision, with no candidate value', async () => {
    const approvals = await admin.execute<{ version_id: string; approved_at: Date; approver: string }>(
      sql`select v.id as version_id, v.approved_at, v.approved_by as approver from jobs.rubric_version v
      where v.workspace_id = ${workspaceId} and v.approved_at is not null`,
    );
    expect(approvals).toHaveLength(5);
    for (const v of approvals) {
      const entries = await admin.execute<{ actor_type: string; actor_id: string; occurred_at: Date; before: unknown }>(
        sql`select actor_type, actor_id, occurred_at, before from audit.entry
        where action = 'rubric.approved' and subject_id = ${v.version_id}`,
      );
      // One entry: the job's hiring owner, at the approval time, and why it moved: it was awaiting their approval.
      expect([...entries]).toEqual([
        {
          actor_type: 'user',
          actor_id: v.approver,
          occurred_at: v.approved_at,
          before: expect.objectContaining({ status: 'awaiting_approval' }),
        },
      ]);
    }
    const log = JSON.stringify([
      ...(await admin.execute(sql`select * from audit.entry where workspace_id = ${workspaceId}`)),
    ]).toLowerCase();
    for (const c of CANDIDATES)
      for (const value of [c.displayName, c.email, c.phone]) expect(log).not.toContain(value.toLowerCase());
  });

  describe('Scenario: The seed is idempotent', () => {
    it('a second run adds and changes no row', async () => {
      const before = await snapshot();
      expect(await seedDemo(app, { appEnv: 'local' })).toBe(workspaceId);
      expect(await snapshot()).toEqual(before);
    });

    // AIV-P1-121: test is a synthetic environment (ADR-017), so the seed runs there.
    // SAFETY: mutation check: removed 'test' from SYNTHETIC_ENVS in seed.ts -> this test failed
    it('runs with APP_ENV test', async () => {
      expect(await seedDemo(app, { appEnv: 'test' })).toBe(workspaceId);
    });
  });

  describe('Scenario: Reset only touches synthetic workspaces', () => {
    // AIV-P1-067: the demo holds approved and superseded rubric versions by now; reset deletes them too.
    it('drops and reseeds the synthetic workspace and leaves a real one untouched', async () => {
      const seeded = [...(await facts(workspaceId))];
      expect(seeded.some((f) => f['status'] === 'superseded')).toBe(true);
      const workspaces = createWorkspaces(app, createAudit(app));
      const real = await workspaces.createWorkspace({
        name: 'Demo Hiring Co',
        company: 'Demo Hiring Co',
        hiringFocus: 'ai_llm_engineering',
        creatorUserId: ALEX,
      });
      const realRows = () =>
        count(sql`select count(*) as n from workspaces.workspace w join workspaces.member m on m.workspace_id = w.id
          where w.id = ${real.id} and not w.synthetic`);
      expect(await realRows()).toBe(1);
      const realBefore = await rowsOf(real.id);
      // AIV-P1-018: a merge names both its people by foreign key, so the purge must delete it before them.
      await admin.execute(sql`insert into candidates.merge
          (id, workspace_id, survivor_id, merged_id, reason, automatic, merged_at, undo_until, moved)
        select gen_random_uuid(), ${workspaceId}, a.id, b.id, 'merged automatically: same CV file', true, now(),
          now() + interval '30 days', '{}'::jsonb
        from (select id from candidates.person where workspace_id = ${workspaceId} order by id limit 1) a,
          (select id from candidates.person where workspace_id = ${workspaceId} order by id offset 1 limit 1) b`);

      // SAFETY: mutation check: dropped the merge delete from deleteSyntheticPeople -> this test failed (merge_survivor_fk)
      const reseeded = await seedDemo(app, { appEnv: 'local', reset: true });
      expect(reseeded).not.toBe(workspaceId);
      const left = (table: string) =>
        count(sql`select count(*) as n from ${sql.raw(table)} where workspace_id = ${workspaceId}`);
      expect(await count(sql`select count(*) as n from workspaces.workspace where id = ${workspaceId}`)).toBe(0);
      for (const t of [
        'workspaces.member',
        'workspaces.job_grant',
        'candidates.merge',
        'candidates.person',
        'candidates.person_identifier',
        'jobs.job',
        'jobs.rubric_version',
        'jobs.competency',
        'evidence.source',
        'evidence.item',
        'intake.application',
        'intake.application_source',
        'interviews.interview',
        'assessment.result',
        'assessment.explanation',
        'decisions.pack',
        'decisions.pack_member',
        'decisions.decision',
        'decisions.member_summary',
      ])
        expect(await left(t)).toBe(0);
      expect(await count(sql`select count(*) as n from candidates.person where workspace_id = ${reseeded}`)).toBe(24);
      expect(await count(sql`select count(*) as n from jobs.job where workspace_id = ${reseeded}`)).toBe(10);
      expect(await count(sql`select count(*) as n from evidence.item where workspace_id = ${reseeded}`)).toBe(127);
      expect(await count(sql`select count(*) as n from intake.application where workspace_id = ${reseeded}`)).toBe(40);
      expect(await count(sql`select count(*) as n from assessment.result where workspace_id = ${reseeded}`)).toBe(40);
      expect(await count(sql`select count(*) as n from decisions.pack_member where workspace_id = ${reseeded}`)).toBe(
        12,
      );
      expect(await count(sql`select count(*) as n from interviews.interview where workspace_id = ${reseeded}`)).toBe(5);
      expect([...(await facts(reseeded))]).toEqual(seeded);
      // The append-only log keeps the old workspace's entries and records the purge last.
      const [last] = await admin.execute<{ action: string }>(
        sql`select action from audit.entry where workspace_id = ${workspaceId} order by seq desc limit 1`,
      );
      expect(last?.action).toBe('workspace.purged');
      // The outbox keeps them too (ids only; aivera_app cannot delete events): consumers accept a person that is gone (AIV-P0-015).
      expect(await left('candidates.outbox')).toBe(24);
      expect(await realRows()).toBe(1);
      expect(await rowsOf(real.id)).toEqual(realBefore);
    });

    // SAFETY: mutation check: granted DELETE on decisions.pack_member and decisions.decision to aivera_app -> this test failed (the deletes went through)
    it('the app role still cannot update or delete a pack member or a decision', async () => {
      const ws = await demoWorkspace();
      expect(await count(sql`select count(*) as n from decisions.pack_member where workspace_id = ${ws}`)).toBe(12);
      for (const query of [
        sql`delete from decisions.pack_member`,
        sql`update decisions.pack_member set backed_score = 100`,
        sql`delete from decisions.decision`,
        sql`update decisions.decision set note = 'changed'`,
      ])
        await expect(asApp(ws, query)).rejects.toThrow(/42501/); // insufficient_privilege
      expect(await count(sql`select count(*) as n from decisions.pack_member where workspace_id = ${ws}`)).toBe(12);
    });

    // SAFETY: mutation check: dropped the isSyntheticWorkspace check from purgeSyntheticPacks and from
    // purgeSyntheticAssessments -> this test failed (no refusal); dropped the "AND NOT synthetic" pack check and the
    // app.workspace_id check from decisions.purge_synthetic_packs -> this test failed (purged: true)
    it('a purge on a workspace that is not synthetic is refused and deletes nothing', async () => {
      const audit = createAudit(app);
      const workspaces = createWorkspaces(app, audit);
      const jobs = createJobs(workspaces, audit);
      const assessment = createAssessment(workspaces, audit, jobs);
      const decisions = createDecisions(workspaces, jobs, assessment, audit);
      const real = await workspaces.createWorkspace({
        name: 'Purge Refused Co',
        company: 'Purge Refused Co',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => decisions.purgeSyntheticPacks(ctx)),
      ).rejects.toMatchObject({ code: 'not_synthetic' });
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => assessment.purgeSyntheticAssessments(ctx)),
      ).rejects.toThrow(ForbiddenError);

      // In the database: the function deletes only in the transaction's own workspace, and only when every pack there
      // is synthetic.
      const ws = await demoWorkspace();
      const members = () => count(sql`select count(*) as n from decisions.pack_member where workspace_id = ${ws}`);
      const purge = sql`select decisions.purge_synthetic_packs(${ws}::uuid) as purged`;
      expect([...(await asApp(real.id, purge))]).toEqual([{ purged: false }]);
      const [own] = await admin.execute<{ id: string }>(sql`insert into decisions.pack
          (id, workspace_id, job_id, rubric_version_id, name, prepared_by, prepared_at, status, synthetic)
        select gen_random_uuid(), workspace_id, job_id, rubric_version_id, 'A real pack', prepared_by, prepared_at, 'ready', false
        from decisions.pack where workspace_id = ${ws} limit 1 returning id`);
      try {
        expect([...(await asApp(ws, purge))]).toEqual([{ purged: false }]);
        expect(await members()).toBe(12);
      } finally {
        await admin.execute(sql`delete from decisions.pack where id = ${own?.id ?? ''}`);
      }
    });

    // SAFETY: mutation check: dropped "AND synthetic" from refuse_approved_version_change and
    // refuse_approved_competency_change -> this test failed (the deletes went through); dropped trigger
    // job_synthetic_frozen_check -> this test failed (the flag flipped, then the delete went through)
    it("a real job's approved rubric version can never be deleted, even with the repository filter removed", async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const jobs = createJobs(workspaces, createAudit(app));
      const real = await workspaces.createWorkspace({
        name: 'Real Hiring Co',
        company: 'Real Hiring Co',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      const versionId = await workspaces.withWorkspace({ userId: ALEX }, real.id, async (ctx) => {
        const { rubricVersion } = await jobs.createJobWithDraftRubric(ctx, {
          title: 'Imported job',
          jobType: 'sales',
          description: 'Imported.',
          synthetic: false,
          competencies: [
            {
              name: 'Delivery',
              evidenceExpected: '',
              weightPercent: 100,
              levelNeeded: 3,
              type: 'mandatory',
              origin: 'from_description',
            },
          ],
        });
        await jobs.submitRubric(ctx, rubricVersion.id);
        await jobs.approveRubric(ctx, rubricVersion.id);
        return rubricVersion.id;
      });
      // Raw deletes in the workspace's own scope: no repository, only row-level security and the triggers.
      const deleting = (statement: SQL) =>
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => ctx.tx.execute(statement));
      await expect(
        deleting(sql`delete from jobs.competency where rubric_version_id = ${versionId}`),
      ).rejects.toMatchObject({ code: '23514', constraint: 'competency_version_frozen_check' });
      await expect(deleting(sql`delete from jobs.rubric_version where id = ${versionId}`)).rejects.toMatchObject({
        code: '23514',
        constraint: 'rubric_version_frozen_check',
      });
      // Nor by flagging the job synthetic first: the flag is fixed when the job is created.
      await expect(
        deleting(sql`update jobs.job set synthetic = true where id in
          (select job_id from jobs.rubric_version where id = ${versionId})`),
      ).rejects.toMatchObject({ code: '23514', constraint: 'job_synthetic_frozen_check' });
      expect(await count(sql`select count(*) as n from jobs.rubric_version where id = ${versionId}`)).toBe(1);
      expect(await count(sql`select count(*) as n from jobs.competency where rubric_version_id = ${versionId}`)).toBe(
        1,
      );
    });

    // SAFETY: mutation check: removed the synthetic check in lockSynthetic (synthetic.ts) -> this test failed (resolved)
    it('the purge refuses a workspace not flagged synthetic, deleting nothing', async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const real = await workspaces.createWorkspace({
        name: 'Gulf Talent Partners',
        company: 'Gulf Talent Partners',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => workspaces.purgeSyntheticWorkspace(ctx)),
      ).rejects.toThrow(WorkspaceError);
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => workspaces.addSyntheticMember(ctx, ALEX, 'admin')),
      ).rejects.toThrow(WorkspaceError);
      expect(await count(sql`select count(*) as n from workspaces.workspace where id = ${real.id}`)).toBe(1);
    });

    // SAFETY: mutation check: removed the isSyntheticWorkspace check in purgeSyntheticPeople -> this test failed (resolved)
    it('the candidates purge refuses a workspace not flagged synthetic, even when everyone in it is', async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const candidates = createCandidates(workspaces);
      const real = await workspaces.createWorkspace({
        name: 'Nadia Freelance',
        company: 'Nadia Freelance',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      await workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) =>
        candidates.findOrCreatePerson(ctx, {
          displayName: 'Hala Saleh',
          identifiers: [{ type: 'email', value: 'hala.saleh@example.com' }],
          synthetic: true,
        }),
      );
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => candidates.purgeSyntheticPeople(ctx)),
      ).rejects.toThrow(CandidateError);
      expect(await count(sql`select count(*) as n from candidates.person where workspace_id = ${real.id}`)).toBe(1);
    });

    // SAFETY: mutation check: removed the isSyntheticWorkspace check in purgeSyntheticJobs -> this test failed (resolved)
    it('the jobs purge refuses a workspace not flagged synthetic, even when every job in it is', async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const jobs = createJobs(workspaces, createAudit(app));
      const real = await workspaces.createWorkspace({
        name: 'Omar Agency',
        company: 'Omar Agency',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      await workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) =>
        jobs.createJob(ctx, {
          title: 'SRE, Core Banking',
          jobType: 'devops_sre',
          description: 'A retail bank is hiring.',
          synthetic: true,
        }),
      );
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => jobs.purgeSyntheticJobs(ctx)),
      ).rejects.toThrow(JobError);
      expect(await count(sql`select count(*) as n from jobs.job where workspace_id = ${real.id}`)).toBe(1);
    });

    // SAFETY: mutation check: removed the isSyntheticWorkspace check in purgeSyntheticApplications -> this test failed (resolved)
    // SAFETY: mutation check: removed the isSyntheticWorkspace check in purgeSyntheticInterviews -> this test failed (resolved)
    it('the applications and interviews purges refuse a workspace not flagged synthetic, deleting nothing', async () => {
      const audit = createAudit(app);
      const workspaces = createWorkspaces(app, audit);
      const jobs = createJobs(workspaces, audit);
      const intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit);
      const interviews = createInterviews(
        workspaces,
        jobs,
        createApprovedRubricReads().approvedRubric,
        findApplication,
      );
      const real = await workspaces.createWorkspace({
        name: 'Khalid Search',
        company: 'Khalid Search',
        hiringFocus: 'several',
        creatorUserId: ALEX,
      });
      // Rows with opaque ids only: the purges must refuse on the workspace's flag, whatever it holds.
      await admin.execute(sql`insert into intake.application (id, workspace_id, person_id, job_id, stage, received_at)
        values (gen_random_uuid(), ${real.id}, gen_random_uuid(), gen_random_uuid(), 'new', now())`);
      await admin.execute(sql`insert into interviews.interview (id, workspace_id, application_id, job_id, candidate_id,
          round, interviewer_user_id, status, rubric_version_id, competency_ids, created_by, created_at)
        values (gen_random_uuid(), ${real.id}, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
          1, ${ALEX}, 'to_schedule', gen_random_uuid(), '{}', ${ALEX}, now())`);
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => intake.purgeSyntheticApplications(ctx)),
      ).rejects.toThrow(IntakeError);
      await expect(
        workspaces.withWorkspace({ userId: ALEX }, real.id, (ctx) => interviews.purgeSyntheticInterviews(ctx)),
      ).rejects.toThrow(InterviewError);
      expect(await count(sql`select count(*) as n from intake.application where workspace_id = ${real.id}`)).toBe(1);
      expect(await count(sql`select count(*) as n from interviews.interview where workspace_id = ${real.id}`)).toBe(1);
    });

    // SAFETY: mutation check: removed the synthetic = false lookup in deleteSyntheticJobs -> this test failed (resolved)
    it('reset refuses a demo workspace holding a job not synthetic and deletes nothing', async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const jobs = createJobs(workspaces, createAudit(app));
      const demo = await seedDemo(app, { appEnv: 'local' });
      const [ap] = await admin.execute<{ id: string }>(
        sql`select id from identity.user where email = 'ap@example.com'`,
      );
      if (!ap) throw new Error('the seed above created AP');
      await workspaces.withWorkspace({ userId: ap.id }, demo, (ctx) =>
        jobs.createJob(ctx, { title: 'Imported job', jobType: 'sales', description: 'Imported.', synthetic: false }),
      );
      const before = await snapshot();
      await expect(seedDemo(app, { appEnv: 'local', reset: true })).rejects.toThrow(JobError);
      expect(await snapshot()).toEqual(before);
    });

    // Last: it leaves a person who is not synthetic in the demo workspace (and the job above), and the candidates
    // purge refuses before the jobs purge; the interviews and applications deleted before it roll back with it.
    // SAFETY: mutation check: removed the synthetic = false lookup in deleteSyntheticPeople -> this test failed (resolved)
    it('reset refuses a demo workspace holding anyone not synthetic and deletes nothing', async () => {
      const workspaces = createWorkspaces(app, createAudit(app));
      const candidates = createCandidates(workspaces);
      const [ap] = await admin.execute<{ id: string }>(
        sql`select id from identity.user where email = 'ap@example.com'`,
      );
      if (!ap) throw new Error('the seed above created AP');
      const demo = await seedDemo(app, { appEnv: 'local' });
      await workspaces.withWorkspace({ userId: ap.id }, demo, (ctx) =>
        candidates.findOrCreatePerson(ctx, {
          displayName: 'Imported person',
          identifiers: [{ type: 'email', value: 'imported@example.com' }],
          synthetic: false,
        }),
      );
      const before = await snapshot();
      await expect(seedDemo(app, { appEnv: 'local', reset: true })).rejects.toThrow(CandidateError);
      expect(await snapshot()).toEqual(before);
    });
  });
});

// AIV-P0-931: SEED_ADMIN_EMAILS. Last, on the demo workspace the blocks above leave (a top-up, not a reset).
describe('Scenario: Listed emails become admins of the demo workspace', () => {
  const OWNER = 'owner@example.com';
  const SECOND = 'second@example.com';
  const adminsOf = (workspace: string) =>
    admin.execute<{ email: string; subject: string; issuer: string }>(sql`
      select u.email, s.subject, s.issuer from workspaces.member m join identity.user u on u.id = m.user_id
      join identity.sign_in_method s on s.user_id = u.id
      where m.workspace_id = ${workspace} and m.role = 'admin' and m.status = 'active'
      and u.email in (${OWNER}, ${SECOND}) order by u.email, s.issuer`);
  const addedFor = (workspace: string) =>
    count(sql`select count(*) as n from audit.entry e join identity.user u on u.id = e.subject_id
      where e.workspace_id = ${workspace} and e.action = 'member.added' and u.email in (${OWNER}, ${SECOND})`);

  it('Scenario: Refused outside local and dev, with the variable set', async () => {
    await expect(seedDemo(app, { appEnv: 'production', adminEmails: OWNER })).rejects.toThrow(
      'Seeding is not allowed in production',
    );
    expect(await count(sql`select count(*) as n from identity.user where email = ${OWNER}`)).toBe(0);
  });

  it('a listed email becomes an admin under a subject that is not the email, audited member.added', async () => {
    const demo = await seedDemo(app, { appEnv: 'local', adminEmails: OWNER });
    const rows = [...(await adminsOf(demo))];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ email: OWNER, issuer: SEED_ISSUER });
    expect(rows[0]?.subject).not.toContain('owner');
    expect(await addedFor(demo)).toBe(1);
  });

  it('Scenario: Seeding twice adds nothing', async () => {
    const demo = await seedDemo(app, { appEnv: 'local', adminEmails: `${OWNER}, ${SECOND}` });
    const before = await snapshot();
    expect(await seedDemo(app, { appEnv: 'local', adminEmails: `${OWNER}, ${SECOND}` })).toBe(demo);
    expect(await snapshot()).toEqual(before);
    expect((await adminsOf(demo)).map((r) => r.email)).toEqual([OWNER, SECOND]);
    expect(await addedFor(demo)).toBe(2);
  });

  it('Scenario: A later real sign-in with that email lands in the seeded workspace', async () => {
    const tenant = 'https://tenant.credalent.example';
    const demo = await seedDemo(app, { appEnv: 'local', adminEmails: OWNER });
    const seeded = await userIdOf(OWNER);
    const user = await createIdentity(app, { trustedIssuer: tenant }).upsertUserFromIdToken({
      issuer: tenant,
      subject: 'tenant-subject-1',
      email: OWNER,
      emailVerified: true,
      displayName: null,
    });
    expect(user.id).toBe(seeded);
    expect(await createWorkspaces(app, createAudit(app)).activeWorkspace(user.id)).toBe(demo);
  });

  // SAFETY: mutation check: printed adminEmails in cli.ts's success line -> this test failed
  it('Scenario: The emails never reach the output, only the count', () => {
    const cli = join(import.meta.dirname, '..', '..', '..', 'tools', 'seed', 'src', 'cli.ts');
    const out = execFileSync(process.execPath, [cli], {
      env: {
        ...process.env,
        APP_ENV: 'local',
        DATABASE_URL: urlFor('aivera_app'),
        SEED_ADMIN_EMAILS: `${OWNER},${SECOND}`,
      },
      stdio: 'pipe',
    }).toString();
    expect(out).toContain('2 admins added');
    expect(out).not.toContain(OWNER);
    expect(out).not.toContain(SECOND);
  });
});
