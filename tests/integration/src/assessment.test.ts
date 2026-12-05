import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAiClient, fakeProvider, memoryTokenBudget } from '@credalent/ai';
import type { AssessmentContract, RubricInput } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { EvidenceContract, RecordEvidenceInput } from '@credalent/evidence';
import { createEvidence } from '@credalent/evidence/composition';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-030 against real PostgreSQL, connected as the non-owner aivera_app role (ADR-004, ADR-005). Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const LINA = '0190d4a2-0000-7000-8000-0000000011aa';
const SARA = '0190d4a2-0000-7000-8000-00000000c001';
const NOW = new Date('2026-11-20T09:00:00.000Z');
// Opaque ids of the jobs module: the Senior AI Engineer job, its rubric version 2 and two of its competencies.
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const RUBRIC: RubricInput = {
  versionId: '0190d4a2-0000-7000-8000-000000000b02',
  competencies: [
    { id: '0190d4a2-0000-7000-8000-0000000c0e01', weightPercent: 60, levelNeeded: 4, type: 'mandatory' },
    { id: '0190d4a2-0000-7000-8000-0000000c0e02', weightPercent: 40, levelNeeded: 2, type: 'desirable' },
  ],
};
const [RETRIEVAL, ARABIC] = RUBRIC.competencies.map((c) => c.id) as [string, string];

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;
let evidence: EvidenceContract;
let assessment: AssessmentContract;
let w1: string;
let w2: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const newWorkspace = async (name: string) =>
  (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
    .id;

const harness = (competencyId: string, level: number): RecordEvidenceInput => ({
  candidateId: SARA,
  source: {
    kind: 'repository',
    label: 'llm-eval-harness',
    url: 'https://code.credalent.example/sara/llm-eval-harness',
    blobFileId: null,
    capturedAt: new Date('2026-11-10T08:00:00.000Z'),
    checkedAt: new Date('2026-11-12T08:00:00.000Z'),
    checkMethod: 'Commit history',
  },
  items: [
    {
      excerpt: 'authored 412 of 460 commits',
      excerptSpan: null,
      provenance: 'corroborated',
      strength: 'strong',
      limit: 'Shows the tooling, not how results changed product decisions.',
      competencies: [{ jobId: JOB, competencyId, level }],
    },
  ],
  synthetic: true,
});

const claim = (competencyId: string, level: number): RecordEvidenceInput => ({
  candidateId: SARA,
  source: {
    kind: 'cv',
    label: 'CV',
    url: null,
    blobFileId: null,
    capturedAt: new Date('2026-11-10T08:00:00.000Z'),
    checkedAt: null,
    checkMethod: null,
  },
  items: [
    {
      excerpt: 'built a Gulf Arabic evaluation set',
      excerptSpan: 'page 2',
      provenance: 'claim',
      strength: 'supporting',
      limit: 'A claim until a document or a second source supports it.',
      competencies: [{ jobId: JOB, competencyId, level }],
    },
  ],
  synthetic: true,
});

// The audited summary of a stored result (application/assessment.ts summarise).
const summary = (
  backedScore: number,
  upperBound: number,
  meetsNeed: number,
  confidence: string,
  retrieval: number,
) => ({
  rubricVersionId: RUBRIC.versionId,
  backedScore,
  upperBound,
  // AIV-P1-263: the harness's real work is corroborated, so all of the backed score is verified.
  verifiedScore: backedScore,
  meetsNeed,
  confidence,
  [`proven:${RETRIEVAL}`]: retrieval,
  [`proven:${ARABIC}`]: 0,
});

// An audit value without its stored result id, to compare the summaries.
const withoutId = (v: Record<string, unknown> | null) => {
  if (!v) return v;
  const { resultId: _id, ...rest } = v;
  return rest;
};

const assessSara = (workspaceId: string) =>
  as(ALEX, workspaceId, async (ctx) =>
    assessment.assessCandidate(ctx, {
      candidateId: SARA,
      jobId: JOB,
      rubric: RUBRIC,
      evidence: await evidence.listEvidenceForCandidate(ctx, SARA, JOB),
    }),
  );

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
  assessment = createAssessment(
    workspaces,
    audit,
    createJobs(workspaces, audit, () => NOW),
    () => NOW,
  );
  w1 = await newWorkspace('Demo hiring team');
  w2 = await newWorkspace('Gulf Talent Partners');
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LINA}, 'interviewer', 'active')`,
    ),
  );
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Migrations', () => {
  it('assessment.ai_feedback, explanation, first_pass, inbox, interview_change, interview_outcome, result and suggested_questions are owned by aivera_migrator with row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tablename as name, t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'assessment' order by name`);
    expect([...tables]).toEqual([
      { name: 'ai_feedback', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'explanation', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'first_pass', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'inbox', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'interview_change', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'interview_outcome', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'result', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'suggested_questions', owner: 'aivera_migrator', rls: true, forced: true },
    ]);
  });

  it('an evidence link level outside 0–5 is refused by the domain and the database', async () => {
    await expect(as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, harness(RETRIEVAL, 6)))).rejects.toThrow(
      'A level is a whole number from 0 to 5',
    );
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, harness(RETRIEVAL, 0)));
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`update evidence.competency_link set level = 9 where workspace_id = ${w1}`),
      ),
    ).rejects.toThrow();
  });
});

describe('Scenario: Claims count zero in the backed score, stored and audited', () => {
  it('a claim alone scores 0 backed; real work raises it; a re-run with nothing new stores nothing; every stored change is audited', async () => {
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, claim(ARABIC, 4)));
    const first = await assessSara(w1);
    expect([first.backedScore, first.upperBound]).toEqual([0, 40]);

    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, harness(RETRIEVAL, 5)));
    const second = await assessSara(w1);
    expect([second.backedScore, second.upperBound, second.meetsNeed, second.confidence]).toEqual([60, 100, 1, 'High']);
    expect(second.competencies[0]?.proven.itemIds).toHaveLength(1);

    const again = await assessSara(w1);
    expect(again.id).toBe(second.id);
    expect(await as(ALEX, w1, (ctx) => assessment.getLatestAssessment(ctx, SARA, JOB))).toEqual(second);

    // A second piece of real work at the same level: the totals stay, the citations change, so it is stored and audited.
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, harness(RETRIEVAL, 5)));
    const third = await assessSara(w1);
    expect(third.id).not.toBe(second.id);
    expect([third.backedScore, third.upperBound]).toEqual([60, 100]);
    expect(third.competencies[0]?.proven.itemIds).toHaveLength(2);

    const entries = await audit.listFor(w1, { type: 'candidate', id: SARA });
    // SAFETY: mutation check: audited only when the backed score or upper bound changed -> this test failed (2 entries)
    expect(entries.map((e) => e.after?.['resultId'])).toEqual([first.id, second.id, third.id]);
    expect(entries.map((e) => e.before?.['resultId'] ?? null)).toEqual([null, first.id, second.id]);
    expect(entries.map((e) => [e.action, withoutId(e.before), withoutId(e.after)])).toEqual([
      ['score.changed', null, summary(0, 40, 0, 'Low', 0)],
      ['score.changed', summary(0, 40, 0, 'Low', 0), summary(60, 100, 1, 'High', 5)],
      ['score.changed', summary(60, 100, 1, 'High', 5), summary(60, 100, 1, 'High', 5)],
    ]);
  });
});

describe('Scenario: Assessments never cross workspaces', () => {
  // SAFETY: mutation check: ALTER POLICY result_tenant_isolation USING (true) WITH CHECK (true) -> this test failed (W2 saw W1's row)
  it("W2 sees none of W1's results, even with no WHERE clause", async () => {
    expect(await as(ALEX, w2, (ctx) => assessment.getLatestAssessment(ctx, SARA, JOB))).toBeNull();
    expect([...(await withWorkspace(app, w2, (tx) => tx.execute(sql`select * from assessment.result`)))]).toEqual([]);
    const [own] = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from assessment.result`),
    );
    expect(own?.n).toBeGreaterThan(0);
  });

  it('a stored result cannot be rewritten', async () => {
    await expect(
      withWorkspace(app, w1, (tx) => tx.execute(sql`update assessment.result set backed_score = 100`)),
    ).rejects.toThrow();
  });
});

const insertExplanation = (workspaceId: string, version: string) =>
  withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into assessment.explanation (result_id, prompt_version, workspace_id, statements, created_at)
          select id, ${version}, ${workspaceId}::uuid, '[]'::jsonb, ${NOW.toISOString()}
          from assessment.result limit 1`,
    ),
  );

describe('Scenario: An explanation is cached per snapshot and never crosses workspaces (AIV-P1-033)', () => {
  // SAFETY: mutation check: dropped the primary key on (result_id, prompt_version) -> this test failed (a second row for one snapshot)
  it('keeps one row per snapshot and prompt version, and a new prompt version is a new row', async () => {
    await insertExplanation(w1, 'assessment.explainRanking@1');
    await expect(insertExplanation(w1, 'assessment.explainRanking@1')).rejects.toThrow();
    await insertExplanation(w1, 'assessment.explainRanking@2');
  });

  // SAFETY: mutation check: ALTER POLICY explanation_tenant_isolation USING (true) WITH CHECK (true) -> this test failed
  it("W2 reads none of W1's explanations, and W1 cannot write one for W2", async () => {
    expect([...(await withWorkspace(app, w2, (tx) => tx.execute(sql`select * from assessment.explanation`)))]).toEqual(
      [],
    );
    await expect(insertExplanation(w2, 'assessment.explainRanking@3')).rejects.toThrow();
  });

  // SAFETY: mutation check: dropped ON DELETE CASCADE from the foreign key -> this test failed (the delete was refused)
  it('is deleted with its result, so an erasure of results leaves none behind (rolled back here)', async () => {
    const rollback = new Error('roll back');
    const counts: (number | undefined)[] = [];
    await withWorkspace(app, w1, async (tx) => {
      const count = async () =>
        (await tx.execute<{ n: number }>(sql`select count(*)::int as n from assessment.explanation`))[0]?.n;
      // Its own row, so the test holds when run alone: one explanation for the first result of the workspace.
      await tx.execute(
        sql`insert into assessment.explanation (result_id, prompt_version, workspace_id, statements, created_at)
            select id, 'assessment.explainRanking@erasure', workspace_id, '[]'::jsonb, ${NOW.toISOString()}
            from assessment.result limit 1`,
      );
      counts.push(await count());
      await tx.execute(sql`delete from assessment.result where id in (select result_id from assessment.explanation)`);
      counts.push(await count());
      throw rollback;
    }).catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
    expect(counts[0]).toBeGreaterThan(0);
    expect(counts[1]).toBe(0);
  });
});

describe('Claims-only candidates rank in tied bands (AIV-P1-244)', () => {
  it('listRanking gives a claims-only row its band of the "up to" score and a backed row none; an interviewer is refused', async () => {
    const jobs = createJobs(workspaces, audit, () => NOW);
    // Sorted, as the fixed clock leaves the opaque id to order a band.
    const [kristine, imran, hessa] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()].toSorted() as [
      string,
      string,
      string,
    ];
    const jobId = await as(ALEX, w1, async (ctx) => {
      const job = await jobs.createJob(ctx, {
        title: 'QA Automation Engineer',
        jobType: 'ai_llm_engineering',
        description: 'QA Automation Engineer, synthetic job for the claims-only bands.',
        synthetic: true,
      });
      // Six competencies: bands of 10 points.
      const saved = await jobs.saveRubric(ctx, job.id, {
        successStatement: 'Ships reliable test suites.',
        competencies: [35, 25, 15, 10, 10, 5].map((weightPercent, i) => ({
          name: `Competency ${i + 1}`,
          evidenceExpected: `Evidence of competency ${i + 1}`,
          weightPercent,
          levelNeeded: 3,
          type: 'mandatory' as const,
          origin: 'from_description' as const,
        })),
      });
      const sent = await jobs.submitRubric(ctx, saved.id);
      await jobs.approveRubric(ctx, sent.id, sent.revision);
      const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, w1, job.id);
      if (!rubric) throw new Error('The rubric was not approved.');
      // [candidate, evidence, [competency index, level]]: Kristine claims up to 47, Imran 49; Hessa has checked work.
      const people = [
        [
          kristine,
          claim,
          [
            [0, 5],
            [2, 4],
          ],
        ],
        [
          imran,
          claim,
          [
            [0, 5],
            [3, 5],
            [5, 4],
          ],
        ],
        [hessa, harness, [[0, 5]]],
      ] as const;
      for (const [candidateId, make, levels] of people) {
        const input = make(RETRIEVAL, 5);
        const competencies = levels.map(([i, level]) => ({
          jobId: job.id,
          competencyId: rubric.competencies[i]?.id ?? '',
          level,
        }));
        await evidence.recordEvidence(ctx, {
          ...input,
          candidateId,
          items: input.items.map((item) => ({ ...item, competencies })),
        });
        await assessment.assessCandidate(ctx, {
          candidateId,
          jobId: job.id,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, job.id),
        });
      }
      return job.id;
    });
    const ranking = await as(ALEX, w1, (ctx) => assessment.listRanking(ctx, jobId));
    if (ranking.status !== 'ranked') throw new Error('Not ranked');
    expect(
      ranking.rows.map((r) => [r.candidateId, r.backedScore, r.upperBound, r.band && `${r.band.from}–${r.band.to}`]),
    ).toEqual([
      [hessa, 35, 35, null],
      [kristine, 0, 50, '50–59'],
      [imran, 0, 50, '50–59'],
    ]);
    await expect(as(LINA, w1, (ctx) => assessment.listRanking(ctx, jobId))).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("My desk's rankings for every job (AIV-P1-266)", () => {
  const FAISAL = '0190d4a2-0000-7000-8000-0000000fa15a';
  let falcon: string;
  let dune: string;

  beforeAll(async () => {
    const jobs = createJobs(workspaces, audit, () => NOW);
    await withWorkspace(app, w1, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${FAISAL}, 'hiring_owner', 'active')`,
      ),
    );
    // Falcon Pay's QA job and Dune Logistics' backend job, each with Sara assessed on checked work.
    [falcon, dune] = await as(ALEX, w1, async (ctx) => {
      const ids: string[] = [];
      for (const title of ['QA Automation Engineer', 'Staff Backend Engineer']) {
        const job = await jobs.createJob(ctx, {
          title,
          jobType: 'ai_llm_engineering',
          description: `${title}, synthetic job for My desk.`,
          synthetic: true,
        });
        const saved = await jobs.saveRubric(ctx, job.id, {
          successStatement: 'Ships reliable work.',
          competencies: [
            {
              name: 'Retrieval',
              evidenceExpected: 'Evidence of retrieval',
              weightPercent: 100,
              levelNeeded: 3,
              type: 'mandatory',
              origin: 'from_description',
            },
          ],
        });
        const sent = await jobs.submitRubric(ctx, saved.id);
        await jobs.approveRubric(ctx, sent.id, sent.revision);
        const rubric = await createApprovedRubricReads().approvedRubric(ctx.tx, w1, job.id);
        if (!rubric) throw new Error('The rubric was not approved.');
        const input = harness(rubric.competencies[0]?.id ?? '', 4);
        await evidence.recordEvidence(ctx, {
          ...input,
          source: {
            ...input.source,
            label: `llm-eval-harness-${ids.length}`,
            url: `${input.source.url}-${ids.length}`,
          },
          items: input.items.map((item) => ({
            ...item,
            competencies: [{ jobId: job.id, competencyId: rubric.competencies[0]?.id ?? '', level: 4 }],
          })),
        });
        await assessment.assessCandidate(ctx, {
          candidateId: SARA,
          jobId: job.id,
          rubric: { versionId: rubric.id, competencies: rubric.competencies },
          evidence: await evidence.listEvidenceForCandidate(ctx, SARA, job.id),
        });
        ids.push(job.id);
      }
      await workspaces.grantJobAccess(ctx, { userId: FAISAL, jobId: ids[1] ?? '' });
      return ids as [string, string];
    });
  });

  it('a recruiter gets every job ranked, each from its own results', async () => {
    const rankings = await as(ALEX, w1, (ctx) => assessment.listRankings(ctx, [falcon, dune]));
    expect(Object.keys(rankings).toSorted()).toEqual([falcon, dune].toSorted());
    for (const jobId of [falcon, dune]) {
      const ranking = rankings[jobId];
      // Level 4 shown against a need of 3: the capped score (AIV-P1-271) is 100, the work meets everything asked.
      expect(ranking?.status === 'ranked' && ranking.rows.map((r) => [r.candidateId, r.backedScore])).toEqual([
        [SARA, 100],
      ]);
    }
  });

  // SAFETY: mutation check: read and returned every job asked (`visible = [...new Set(jobIds)]`) -> this test failed
  // (Faisal saw Falcon Pay's job)
  it("a hiring owner granted only Dune's job gets only it; nothing of Falcon Pay's job is returned", async () => {
    const rankings = await as(FAISAL, w1, (ctx) => assessment.listRankings(ctx, [falcon, dune]));
    expect(Object.keys(rankings)).toEqual([dune]);
    expect(await as(LINA, w1, (ctx) => assessment.listRankings(ctx, [falcon, dune]))).toEqual({});
  });

  it('another workspace reads nothing: the repository filter and row-level security both hold', async () => {
    expect(await as(ALEX, w2, (ctx) => assessment.listRankings(ctx, [falcon, dune]))).toEqual({});
    // With the workspace filter removed, row-level security alone still hides W1's results from W2.
    const rows = await withWorkspace(app, w2, (tx) =>
      tx.execute(sql`select id from assessment.result where job_id in (${falcon}, ${dune})`),
    );
    expect([...rows]).toEqual([]);
  });
});

describe('Who may assess', () => {
  it('an interviewer can neither assess nor read assessments', async () => {
    await expect(
      as(LINA, w1, (ctx) =>
        assessment.assessCandidate(ctx, { candidateId: SARA, jobId: JOB, rubric: RUBRIC, evidence: [] }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(as(LINA, w1, (ctx) => assessment.getLatestAssessment(ctx, SARA, JOB))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

// Feature: Suggested interview questions per evidence gap (AIV-P1-113), on PostgreSQL. Daniel Novak (synthetic): his
// "Retrieval and evaluation" rests on a CV line, and nothing is recorded for "Arabic and bilingual NLP".
const suggestedQuestion = (text: string, sourceId: string, quote: string) => ({
  text,
  strongAnswer: 'Names the set, who built it and what was held out.',
  weakAnswer: 'Repeats the figure without saying how it was measured.',
  citations: [{ sourceId, quote }],
});
/** `promise`, or 'timeout' after `ms`. */
const within = <T>(promise: Promise<T>, ms: number) =>
  Promise.race([promise, new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), ms))]);
const countQuestions = async (workspaceId: string) =>
  (
    await withWorkspace(app, workspaceId, (tx) =>
      tx.execute<{ n: number }>(sql`select count(*)::int as n from assessment.suggested_questions`),
    )
  )[0]?.n;

describe('Scenario: Questions are kept for the snapshot they were made from (AIV-P1-113)', () => {
  const DANIEL = '0190d4a2-0000-7000-8000-00000000c002';
  const CLAIM = 'raised answer accuracy from 71% to 88%';
  const retrieval = {
    competencyId: 'C1',
    questions: [
      suggestedQuestion('How was the 71% measured, on which questions, and who built that set?', 'S1', CLAIM),
      suggestedQuestion('What did you change yourself to move accuracy from 71% to 88%?', 'S1', 'from 71% to 88%'),
    ],
  };
  const arabic = {
    competencyId: 'C2',
    questions: [
      suggestedQuestion('Tell me about an Arabic evaluation set you built.', 'S2', 'Arabic evaluation sets'),
      suggestedQuestion('What did that set show that an English one missed?', 'S2', 'evaluation sets they built'),
    ],
  };
  // The first snapshot has both gaps; once Arabic is backed by checked work, only the first is left.
  const provider = fakeProvider({
    fixtures: [{ when: 'C2: Arabic and bilingual NLP', completion: JSON.stringify({ gaps: [retrieval, arabic] }) }],
    completion: JSON.stringify({ gaps: [retrieval] }),
  });
  const model = createAiClient({ provider, budget: memoryTokenBudget() });
  let pool: Db;
  let poolWorkspaces: WorkspacesContract;
  let questions: AssessmentContract;
  let modelCalls = 0;
  /** Set to hold every model call until two have arrived: two requests in flight for one snapshot. */
  let gate: { arrived: number; both: Promise<void>; open: () => void; wanted?: number } | undefined;

  const danielClaim: RecordEvidenceInput = {
    ...claim(RETRIEVAL, 4),
    candidateId: DANIEL,
    items: claim(RETRIEVAL, 4).items.map((item) => ({ ...item, excerpt: CLAIM, excerptSpan: 'page 1' })),
  };
  const assessDaniel = () =>
    as(ALEX, w1, async (ctx) =>
      assessment.assessCandidate(ctx, {
        candidateId: DANIEL,
        jobId: JOB,
        rubric: RUBRIC,
        evidence: await evidence.listEvidenceForCandidate(ctx, DANIEL, JOB),
      }),
    );
  beforeAll(async () => {
    // Two connections, so two requests can be in flight at once.
    pool = createDb(urlFor('aivera_app'), { max: 2 });
    const poolAudit = createAudit(pool);
    poolWorkspaces = createWorkspaces(pool, poolAudit);
    questions = createAssessment(
      poolWorkspaces,
      poolAudit,
      createJobs(poolWorkspaces, poolAudit, () => NOW),
      () => NOW,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        ai: {
          generateStructured: async (input) => {
            modelCalls++;
            if (gate) {
              if (++gate.arrived === (gate.wanted ?? 2)) gate.open();
              await gate.both;
            }
            return model.generateStructured(input);
          },
        },
        approvedRubric: async () => ({
          id: RUBRIC.versionId,
          competencies: [
            { id: RETRIEVAL, name: 'Retrieval and evaluation', evidenceExpected: 'Eval sets they built.' },
            { id: ARABIC, name: 'Arabic and bilingual NLP', evidenceExpected: 'Arabic evaluation sets they built.' },
          ],
        }),
        evidence: (ctx, candidateId, jobId) => evidence.listEvidenceForCandidate(ctx, candidateId, jobId),
        identifiersOf: async () => ({ names: ['Daniel Novak'], emails: [], phones: [] }),
        changes: async () => [],
        jobOf: async () => ({ title: 'Senior AI Engineer', domainPack: null }),
      },
    );
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, danielClaim));
    await assessDaniel();
  });

  afterAll(async () => {
    await pool?.$client.end();
  });

  const suggest = (workspaceId = w1) =>
    questions.suggestInterviewQuestions(
      (work) => poolWorkspaces.withWorkspace({ userId: ALEX }, workspaceId, work),
      DANIEL,
      JOB,
    );
  const stored = () =>
    poolWorkspaces.withWorkspace({ userId: ALEX }, w1, (ctx) => questions.getSuggestedQuestions(ctx, DANIEL, JOB));

  it('one stored set per snapshot: a second request reuses it and asks no model', async () => {
    expect((await stored())?.status).toBe('not_suggested');
    const first = await suggest();
    if (first?.status !== 'suggested') throw new Error(`not suggested: ${first?.status}`);
    expect(first.gaps.map((g) => [g.competencyId, g.questions.length])).toEqual([
      [RETRIEVAL, 2],
      [ARABIC, 2],
    ]);
    // The CV line is cited by its evidence item; the competency with no evidence by its rubric line.
    expect(first.gaps[0]?.questions[0]?.citations).toEqual([{ itemId: expect.any(String), quote: CLAIM }]);
    expect(first.gaps[1]?.questions[0]?.citations).toEqual([{ itemId: null, quote: 'Arabic evaluation sets' }]);
    expect(await suggest()).toEqual(first);
    expect(await stored()).toEqual(first);
    expect(modelCalls).toBe(1);
    expect(await countQuestions(w1)).toBe(1);
    // Guidance only: no audit entry and no new result.
    expect((await audit.listFor(w1, { type: 'candidate', id: DANIEL })).map((e) => e.action)).toEqual([
      'score.changed',
    ]);
  });

  // SAFETY: mutation check: dropped the primary key's conflict handling (plain insert) -> this test failed (the second
  // request threw a unique violation)
  it('new evidence changes the snapshot: the stored set is stale, and a duplicated request in flight stores once', async () => {
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, { ...harness(ARABIC, 5), candidateId: DANIEL }));
    const next = await assessDaniel();
    expect(await stored()).toMatchObject({ status: 'suggested', stale: true });

    const { promise: both, resolve: open } = Promise.withResolvers<void>();
    gate = { arrived: 0, both, open };
    const [one, two] = await Promise.all([suggest(), suggest()]);
    gate = undefined;
    // Both asked the model (neither saw a stored set), one answer was stored, and both show that one.
    expect(modelCalls).toBe(3);
    expect(one).toMatchObject({ status: 'suggested', stale: false, resultId: next.id });
    expect(two).toEqual(one);
    expect(await countQuestions(w1)).toBe(2);
  });

  // SAFETY: mutation check: ALTER POLICY suggested_questions_tenant_isolation USING (true) WITH CHECK (true) -> this
  // test failed (W2 read W1's questions)
  it("W2 reads none of W1's questions with the repository filter removed, and W1 cannot write one for W2", async () => {
    expect([
      ...(await withWorkspace(app, w2, (tx) => tx.execute(sql`select * from assessment.suggested_questions`))),
    ]).toEqual([]);
    expect(await countQuestions(w1)).toBeGreaterThan(0);
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(
          sql`insert into assessment.suggested_questions (result_id, workspace_id, prompt_version, gaps, created_at)
              select id, ${w2}::uuid, 'assessment.suggestQuestions@2', '[]'::jsonb, ${NOW.toISOString()}
              from assessment.result where id not in (select result_id from assessment.suggested_questions) limit 1`,
        ),
      ),
    ).rejects.toThrow();
    // The same candidate id in W2 has no snapshot there: nothing is found, and no model is asked.
    expect(await suggest(w2)).toBeNull();
    expect(modelCalls).toBe(3);
  });

  it('is deleted with its result, so an erasure of results leaves none behind (rolled back here)', async () => {
    const rollback = new Error('roll back');
    const counts: (number | undefined)[] = [];
    await withWorkspace(app, w1, async (tx) => {
      const left = async () =>
        (await tx.execute<{ n: number }>(sql`select count(*)::int as n from assessment.suggested_questions`))[0]?.n;
      counts.push(await left());
      await tx.execute(
        sql`delete from assessment.result where id in (select result_id from assessment.suggested_questions)`,
      );
      counts.push(await left());
      throw rollback;
    }).catch((error: unknown) => {
      if (error !== rollback) throw error;
    });
    expect(counts).toEqual([2, 0]);
  });

  // AIV-P1-169: four asks waiting on the model over this pool of two connections.
  // SAFETY: mutation check: ran generateStructured inside an inWorkspace step in suggestInterviewQuestions -> this test failed (2 of 4 asks arrived)
  it('Scenario: Concurrent asks do not exhaust the pool: no connection is held while the model is pending', async () => {
    // A new claim: a new snapshot with a gap, so each ask calls the model.
    await as(ALEX, w1, (ctx) => evidence.recordEvidence(ctx, { ...claim(RETRIEVAL, 5), candidateId: DANIEL }));
    await assessDaniel();
    expect((await stored())?.status).toBe('suggested');
    const { promise: both, resolve: open } = Promise.withResolvers<void>();
    const arrived = Promise.withResolvers<void>();
    gate = { arrived: 0, both, open: () => arrived.resolve(), wanted: 4 };
    const asks = Promise.allSettled([suggest(), suggest(), suggest(), suggest()]);
    try {
      expect(await within(arrived.promise, 5000)).not.toBe('timeout');
      expect(await within(pool.execute(sql`select 1 as ok`), 2000)).not.toBe('timeout');
      const [idle] = await admin.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_stat_activity where usename = 'aivera_app' and state like 'idle in transaction%'`,
      );
      expect(idle?.n).toBe(0);
    } finally {
      open();
      gate = undefined;
    }
    // Each settles once the model answers (this fixed answer cites the earlier evidence, so it is refused: no set).
    expect((await asks).map((r) => r.status)).toEqual(['fulfilled', 'fulfilled', 'fulfilled', 'fulfilled']);
  });
});
