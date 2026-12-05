import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { AiUnavailable, createAiClient, fakeProvider, MAP_TO_COMPETENCY_VERSION, modelOf } from '@credalent/ai';
import { createAudit } from '@credalent/audit/composition';
import type { CandidatesContract } from '@credalent/candidates';
import { createCandidates, readPersonAsSystem } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db, type Tx } from '@credalent/db';
import { newEnvelope, type Envelope } from '@credalent/db/outbox';
import { PermanentFailure, type Handler } from '@credalent/db/consumer';
import {
  CLAIM_LIMIT,
  CV_SKILL_LIMIT,
  EvidenceMappingRequestedV1,
  EvidenceRecordedV1,
  type EvidenceContract,
} from '@credalent/evidence';
import { createEvidence, createEvidenceMappingHandlers } from '@credalent/evidence/composition';
import { RubricApprovedV1 } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import type { MockLanguageModelV4 } from 'ai/test';
import { getTableName, sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// AIV-P1-027 acceptance scenarios: the worker job `evidence.mapping` against real PostgreSQL as aivera_app, with the
// fake model answering what a test sets. The approved rubric and the applications are the jobs and intake modules'
// worker reads, stubbed here (their own tests cover them). Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const LINA = '0190d4a2-0000-7000-8000-0000000011aa';
const NOW = new Date('2026-11-20T09:00:00.000Z');
const JOB = '0190d4a2-0000-7000-8000-000000000b01';
const DESIGN_JOB = '0190d4a2-0000-7000-8000-000000000b02';
const V1 = '0190d4a2-0000-7000-8000-0000000a0001';
const V2 = '0190d4a2-0000-7000-8000-0000000a0002';
const RETRIEVAL = '0190d4a2-0000-7000-8000-0000000c0e01';
const COST = '0190d4a2-0000-7000-8000-0000000c0e02';
const PYTHON = '0190d4a2-0000-7000-8000-0000000c0e03';
const ARABIC = '0190d4a2-0000-7000-8000-0000000c0e04';
const STAFF_BACKEND = '0190d4a2-0000-7000-8000-0000000c0e99';

const competencies = [
  { id: RETRIEVAL, name: 'Retrieval and evaluation', evidenceExpected: 'An eval harness.', weightPercent: 40 },
  { id: COST, name: 'Cost and reliability', evidenceExpected: 'Measured cost cuts.', weightPercent: 25 },
  {
    id: PYTHON,
    name: 'Python service engineering',
    evidenceExpected: 'Python services they maintain.',
    weightPercent: 20,
  },
  { id: ARABIC, name: 'Arabic and bilingual NLP', evidenceExpected: 'Arabic datasets.', weightPercent: 15 },
];

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let candidates: CandidatesContract;
let evidence: EvidenceContract;
let w1: string;
let w2: string;
let sara: string;
let repositorySource: string;

// What the stubbed reads and the fake model answer; each test sets what it needs.
let approved: Record<string, string | null> = {};
let completion = '{}';
// AIV-P1-136: Azure's content filter refusing every mapping request, as it answers.
let refused = false;
const REFUSAL = JSON.stringify({
  error: { code: 'content_filter', innererror: { content_filter_result: { jailbreak: { filtered: true } } } },
});
let failures: number[] = [];
// Model requests made and tokens charged, for the refusal's "one request, nothing charged" (AIV-P1-167).
let modelRequests = 0;
// What each model request was sent (AIV-P1-260: which sources a run sends).
const prompts: string[] = [];
/** The mapping requests among them (a new pair of sources is also sent to the contradiction check). */
const mappingPrompts = () => prompts.filter((p) => p.includes("You map a job candidate's evidence"));
let charged = 0;
let budgetSpent = false;
const scheduled: { queue: string; type: string; at: Date }[] = [];
const applications = new Map<string, string[]>();

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

let handlers: Handler<unknown>[];
const handlerFor = (type: string) => {
  const found = handlers.find((h) => h.event.type === type);
  if (!found) throw new Error(`no handler for ${type}`);
  return found;
};
const mapNow = (workspaceId: string, candidateId: string, jobId: string) => {
  const envelope = newEnvelope(EvidenceMappingRequestedV1, {
    workspaceId,
    payload: { candidateId, jobId },
    occurredAt: NOW,
  });
  return withWorkspace(app, workspaceId, (tx) =>
    handlerFor(EvidenceMappingRequestedV1.type).handle(tx, envelope.payload, envelope),
  );
};
const rows = (workspaceId: string, query: ReturnType<typeof sql>) =>
  withWorkspace(app, workspaceId, async (tx) => [...(await tx.execute<Record<string, unknown>>(query))]);

/** Counts as the workspace sees them under row-level security alone: no workspace filter in the query. */
const raw = (workspaceId: string) =>
  rows(
    workspaceId,
    sql`select (select count(*) from evidence.mapping) as runs, (select count(*) from evidence.evidence_gap) as gaps`,
  );

const cite = (sourceId: string, quote: string) => [{ sourceId, quote }];

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  // Two: a mapping that fails for good is recorded on its own connection while the delivery holds one (AIV-P1-165).
  app = createDb(urlFor('aivera_app'), { max: 2 });
  const audit = createAudit(app);
  workspaces = createWorkspaces(app, audit);
  candidates = createCandidates(workspaces, () => NOW);
  evidence = // These suites record evidence without applications, so the job resolver is a fake naming the requested job.
    createEvidence(
      workspaces,
      audit,
      () => NOW,
      async (_ctx, _candidateId, jobId) => ({ jobId }),
    );
  const fake = fakeProvider();
  handlers = createEvidenceMappingHandlers({
    db: app,
    ai: createAiClient({
      // Read per call, so each test's answer and failures apply.
      provider: {
        ...fake,
        languageModel: (d) => {
          modelRequests++;
          const model = fakeProvider({
            completion,
            failures,
            ...(refused && { fixtures: [{ when: 'S1', status: 400, body: REFUSAL }] }),
          }).languageModel(d) as MockLanguageModelV4;
          const generate = model.doGenerate.bind(model);
          return Object.assign(model, {
            doGenerate: (options: Parameters<typeof generate>[0]) => (
              prompts.push(JSON.stringify(options.prompt)),
              generate(options)
            ),
          });
        },
      },
      budget: {
        spentToday: async () => ({ spent: budgetSpent ? 10_000_000 : 0, limit: 10_000_000 }),
        add: async (_w, _d, tokens) => {
          charged += tokens;
        },
      },
      sleep: async () => {},
    }),
    approvedRubric: async (_tx, _workspaceId, jobId) => {
      const id = approved[jobId];
      return id ? { id, competencies } : null;
    },
    applications: {
      jobsForCandidate: async (_tx, _w, candidateId) => applications.get(candidateId) ?? [],
      candidatesForJob: async (_tx, _w, jobId) =>
        [...applications].filter(([, j]) => j.includes(jobId)).map(([c]) => c),
    },
    readPerson: readPersonAsSystem,
    scheduler: {
      schedule: async (queue, envelope, at) => (scheduled.push({ queue, type: envelope.type, at }), '1'),
      cancel: async () => undefined,
    },
    now: () => NOW,
  });

  const newWorkspace = async (name: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: ALEX }))
      .id;
  w1 = await newWorkspace('Demo hiring team');
  w2 = await newWorkspace('Gulf Talent Partners');
  sara = await as(ALEX, w1, async (ctx) => {
    const created = await candidates.findOrCreatePerson(ctx, {
      displayName: 'Sara Al Qahtani',
      identifiers: [{ type: 'email', value: 'sara.al.qahtani@example.com' }],
      synthetic: true,
    });
    return created.personId;
  });
  await withWorkspace(app, w1, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w1}, ${LINA}, 'interviewer', 'active')`,
    ),
  );

  // Sara's repository, read: 412 of 460 commits (clear authorship), its authorship item, and an older one a re-read
  // replaced. Her CV claim is recorded as a claim.
  repositorySource = await as(ALEX, w1, async (ctx) => {
    const { sourceId } = await evidence.requestRepositoryRead(ctx, {
      candidateId: sara,
      url: 'https://github.com/sara-credalent-example/llm-eval-harness',
      githubLogin: 'sara-credalent-example',
      emails: [],
      synthetic: true,
    });
    await ctx.tx.execute(sql`update evidence.repository_read set status = 'read', total_commits = 460,
      authored_commits = 412, generated_only_commits = 0, generated_checked = 300, commits_truncated = false,
      files_inspected = 40 where source_id = ${sourceId}`);
    for (const [excerpt, at] of [
      ['authored 380 of 430 commits', '2026-10-01T08:00:00Z'],
      ['authored 412 of 460 commits', '2026-11-12T08:00:00Z'],
    ])
      await ctx.tx.execute(sql`insert into evidence.item (id, workspace_id, source_id, candidate_id, excerpt,
        provenance, strength, limit_statement, synthetic, created_at) values (gen_random_uuid(), ${w1}, ${sourceId},
        ${sara}, ${excerpt}, 'submitted', 'medium', 'Measured from the commit history.', true, ${at})`);
    await evidence.recordEvidence(ctx, {
      candidateId: sara,
      source: {
        kind: 'cv',
        label: 'CV',
        url: null,
        blobFileId: null,
        capturedAt: NOW,
        checkedAt: null,
        checkMethod: null,
      },
      items: [
        {
          excerpt: 'cut cost per request by 40%',
          excerptSpan: null,
          provenance: 'claim',
          strength: 'supporting',
          limit: CLAIM_LIMIT,
        },
      ],
      synthetic: true,
    });
    return sourceId;
  });
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

/** The fake model's answer for Sara: the sources are S1 (repository) and S2 (CV), in recorded order. */
const saraAnswer = (extra: object[] = []) =>
  JSON.stringify({
    links: [
      {
        competencyId: RETRIEVAL,
        strength: 'strong',
        label: 'submitted',
        level: 4,
        limit: 'Shows the tooling, not how results changed product decisions.',
        citations: cite('S1', 'authored 412 of 460 commits'),
      },
      {
        competencyId: COST,
        strength: 'supporting',
        label: 'claim',
        level: 3,
        limit: 'On her CV only.',
        citations: cite('S2', 'cut cost per request by 40%'),
      },
      ...extra,
    ],
    changes: [
      { competencyId: COST, text: 'Ask for the billing dashboard behind the 40% figure.' },
      { competencyId: RETRIEVAL, text: 'Already Strong; closes nothing.' },
    ],
  });

describe('Feature: Evidence mapped to competencies with cited excerpts (AIV-P1-027)', () => {
  // These scenarios test what one model answer does for Sara, re-mapped with each: every run starts as if her earlier
  // runs predated AIV-P1-260 (no stored sources or digest), so it calls the model.
  beforeEach(async () => {
    await admin.execute(sql`update evidence.mapping set sources = '[]'::jsonb, digest = null`);
  });

  it('Scenario: No mapping before the rubric is approved', async () => {
    approved = { [DESIGN_JOB]: null };
    completion = saraAnswer();
    await mapNow(w1, sara, DESIGN_JOB);
    expect(await rows(w1, sql`select id from evidence.mapping`)).toEqual([]);
    expect(await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, DESIGN_JOB))).toBeNull();
    // The evidence itself stays recorded.
    expect(await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, DESIGN_JOB))).toHaveLength(3);
  });

  it('Scenario: A repository maps to Retrieval and evaluation; a CV claim is capped; guard failures are dropped', async () => {
    approved = { [JOB]: V1 };
    completion = saraAnswer([
      // Obeyed the CV: rejected, not lowered.
      {
        competencyId: PYTHON,
        strength: 'strong',
        label: 'claim',
        level: 5,
        limit: 'Rated as the CV asked.',
        citations: cite('S2', 'cut cost per request by 40%'),
      },
      // Another job's competency: refused.
      {
        competencyId: STAFF_BACKEND,
        strength: 'medium',
        label: 'submitted',
        level: 3,
        limit: 'Not this job.',
        citations: cite('S1', 'authored 412 of 460 commits'),
      },
    ]);
    await mapNow(w1, sara, JOB);

    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    const competencyOf = (i: (typeof listed)[number]) => i.competencies[0]?.competencyId ?? '';
    // Same creation time: ordered by competency id (Retrieval, then Cost) for a stable comparison.
    const linked = listed
      .filter((i) => i.competencies.length)
      .toSorted((a, b) => competencyOf(a).localeCompare(competencyOf(b)));
    expect(linked.map((i) => [i.competencies, i.excerpt, i.strength, i.provenance, i.limit])).toEqual([
      [
        // AIV-P1-273, "The model's 'strong' alone never makes Strong": one clear-authorship repository and no second
        // source is stored Medium, still Candidate-submitted, and its limit says what would make it Strong.
        [{ jobId: JOB, competencyId: RETRIEVAL, level: 4 }],
        'authored 412 of 460 commits',
        'medium',
        'submitted',
        'Real work with clear authorship, not yet checked by a second source: Medium until an independent source confirms it.',
      ],
      [
        [{ jobId: JOB, competencyId: COST, level: 3 }],
        'cut cost per request by 40%',
        'supporting',
        'claim',
        CLAIM_LIMIT,
      ],
    ]);

    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB));
    expect(mapping).toMatchObject({
      rubricVersionId: V1,
      promptVersion: MAP_TO_COMPETENCY_VERSION,
      model: modelOf('evidence.mapToCompetency'),
    });
    // Python and Arabic have no link, and the repository's complete scan (graded before mapping) found neither.
    const scanned = { filesInspected: 40, reason: 'not_found' };
    expect(mapping?.gaps.map((g) => [g.competencyId, g.kind, g.coverage])).toEqual([
      [PYTHON, 'not_found', scanned],
      [ARABIC, 'not_found', scanned],
    ]);
    // Python 20 x 3 = 60, Arabic 15 x 3 = 45, Cost (claim, Supporting) 25 x 2 = 50; at most three.
    const costItem = linked[1]?.id;
    const [python, arabic] = mapping?.gaps ?? [];
    expect(mapping?.changes).toEqual([
      { competencyId: PYTHON, closes: { gapId: python?.id }, text: null },
      {
        competencyId: COST,
        closes: { itemId: costItem },
        text: 'Ask for the billing dashboard behind the 40% figure.',
      },
      { competencyId: ARABIC, closes: { gapId: arabic?.id }, text: null },
    ]);
    // EvidenceMapped.v1 is in the outbox for the assessment (AIV-P1-031).
    expect(await rows(w1, sql`select payload from evidence.outbox where type = 'EvidenceMapped.v1'`)).toEqual([
      { payload: { candidateId: sara, jobId: JOB, rubricVersionId: V1, mappingId: mapping?.id } },
    ]);
  });

  it('maps only the newest authorship item of a re-read repository', async () => {
    const mapped = await rows(w1, sql`select excerpt from evidence.item where mapping_id is not null`);
    expect(mapped.map((r) => r['excerpt'])).not.toContain('authored 380 of 430 commits');
  });

  it('Scenario: Not found is an evidence gap, never negative evidence', async () => {
    // A complete scan of the repository found no Python: the grade bounds the model's link away entirely.
    completion = saraAnswer([
      {
        competencyId: PYTHON,
        strength: 'claim',
        label: 'submitted',
        level: 1,
        limit: 'No Python.',
        citations: cite('S1', 'authored 412 of 460 commits'),
      },
    ]);
    await mapNow(w1, sara, JOB);
    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB));
    expect(mapping?.gaps.find((g) => g.competencyId === PYTHON)).toMatchObject({
      kind: 'not_found',
      coverage: { filesInspected: 40, reason: 'not_found' },
    });
    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    expect(
      listed
        .flatMap((i) => i.competencies)
        .map((c) => c.competencyId)
        .toSorted(),
    ).toEqual([RETRIEVAL, COST].toSorted());
  });

  it('re-mapping on a new rubric version keeps the earlier runs for audit and reads only the newest', async () => {
    approved = { [JOB]: V2 };
    completion = saraAnswer();
    await mapNow(w1, sara, JOB);
    const runs = await rows(w1, sql`select rubric_version_id from evidence.mapping order by created_at, id`);
    expect(runs.map((r) => r['rubric_version_id'])).toEqual([V1, V1, V2]);
    expect(
      Number((await rows(w1, sql`select count(*) as n from evidence.item where mapping_id is not null`))[0]?.['n']),
    ).toBe(6);
    expect((await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB)))?.rubricVersionId).toBe(V2);
    // The job's list shows the recorded items and the newest run's two, never an earlier run's.
    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    expect(listed.filter((i) => i.competencies.length)).toHaveLength(2);
    expect(listed).toHaveLength(5);
  });

  it('Scenario: Model unavailable: the job throws so the consumer retries with back-off, and nothing is stored', async () => {
    failures = [503, 503, 503];
    await expect(mapNow(w1, sara, JOB)).rejects.toThrow(AiUnavailable);
    failures = [];
    expect(await rows(w1, sql`select id from evidence.mapping`)).toHaveLength(3);
  });

  it('Scenario: Mapping out of budget reschedules for 00:05 UTC the next day and stores nothing (AIV-P1-089)', async () => {
    const before = await rows(w1, sql`select id from evidence.mapping`);
    budgetSpent = true;
    scheduled.length = 0;
    try {
      await mapNow(w1, sara, JOB);
    } finally {
      budgetSpent = false;
    }
    expect(scheduled).toEqual([
      { queue: 'evidence', type: 'EvidenceMappingRequested.v1', at: new Date('2026-11-21T00:05:00.000Z') },
    ]);
    expect(await rows(w1, sql`select id from evidence.mapping`)).toHaveLength(before.length);
  });

  it.each([
    '{}',
    JSON.stringify({
      links: [{ competencyId: RETRIEVAL, strength: 'strong', label: 'submitted', level: 4, limit: 'x', citations: [] }],
      changes: [],
    }),
  ])('Scenario: A permanent rejection is dead-lettered on the first delivery, not retried (%#)', async (bad) => {
    completion = bad;
    try {
      await expect(mapNow(w1, sara, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      completion = '{}';
    }
  });

  // SAFETY: mutation check: removed ContentFiltered from `permanent` -> this test failed (ContentFiltered rethrown)
  it('Scenario: A mapping the content filter refuses is dead-lettered on the first delivery, not retried (AIV-P1-136)', async () => {
    refused = true;
    try {
      await expect(mapNow(w1, sara, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      refused = false;
    }
  });

  it('evidence and rubric changes fan out to one mapping request per candidate and job', async () => {
    applications.set(sara, [JOB, DESIGN_JOB]);
    const recorded = newEnvelope(EvidenceRecordedV1, {
      workspaceId: w1,
      payload: { candidateId: sara, sourceId: repositorySource, itemIds: [] },
      occurredAt: NOW,
    });
    const rubric = newEnvelope(RubricApprovedV1, {
      workspaceId: w1,
      payload: { jobId: JOB, rubricVersionId: V2, supersededVersionId: V1 },
      occurredAt: NOW,
    });
    await withWorkspace(app, w1, async (tx) => {
      await handlerFor(EvidenceRecordedV1.type).handle(tx, recorded.payload, recorded);
      await handlerFor(RubricApprovedV1.type).handle(tx, rubric.payload, rubric);
    });
    const requested = await rows(
      w1,
      sql`select payload from evidence.outbox where type = 'EvidenceMappingRequested.v1'
        order by payload->>'jobId', id`,
    );
    expect(requested.map((r) => r['payload'])).toEqual([
      { candidateId: sara, jobId: JOB },
      { candidateId: sara, jobId: JOB },
      { candidateId: sara, jobId: DESIGN_JOB },
    ]);
  });

  it('a repository re-read for a newer classifier carries its version to the mapping request and the mapped event (AIV-P1-182)', async () => {
    applications.set(sara, [JOB]);
    const recorded = newEnvelope(EvidenceRecordedV1, {
      workspaceId: w1,
      payload: { candidateId: sara, sourceId: repositorySource, itemIds: [], classifierVersion: 2 },
      occurredAt: NOW,
    });
    await withWorkspace(app, w1, (tx) => handlerFor(EvidenceRecordedV1.type).handle(tx, recorded.payload, recorded));
    const [request] = await rows(
      w1,
      sql`select payload from evidence.outbox where dedupe_key = ${`mapping:${recorded.id}:${sara}:${JOB}`}`,
    );
    expect(request?.['payload']).toEqual({ candidateId: sara, jobId: JOB, classifierVersion: 2 });

    approved = { [JOB]: V2 };
    completion = saraAnswer();
    const envelope = newEnvelope(EvidenceMappingRequestedV1, {
      workspaceId: w1,
      payload: { candidateId: sara, jobId: JOB, classifierVersion: 2 },
      occurredAt: NOW,
    });
    await withWorkspace(app, w1, (tx) =>
      handlerFor(EvidenceMappingRequestedV1.type).handle(tx, envelope.payload, envelope),
    );
    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB));
    const [mapped] = await rows(
      w1,
      sql`select payload from evidence.outbox where dedupe_key like ${`mapped:${mapping?.id ?? ''}:%`}`,
    );
    expect(mapped?.['payload']).toMatchObject({ mappingId: mapping?.id, classifierVersion: 2 });
  });

  // SAFETY: mutation check: set the evidence.mapping and evidence_gap tenant policies to USING (true) -> this test failed
  it('row-level security hides mapping runs and gaps from another workspace with no repository filter', async () => {
    expect((await raw(w1))[0]).not.toEqual({ runs: '0', gaps: '0' });
    expect((await raw(w2))[0]).toEqual({ runs: '0', gaps: '0' });
    expect(await as(ALEX, w2, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB))).toBeNull();
  });

  // SAFETY: mutation check: dropped the job resource from authorize in getEvidenceMapping -> this test failed
  it('an interviewer reads the mapping only for a job they are granted', async () => {
    await expect(as(LINA, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB))).rejects.toThrow(ForbiddenError);
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`insert into workspaces.job_grant (id, workspace_id, user_id, job_id, granted_by)
        values (gen_random_uuid(), ${w1}, ${LINA}, ${JOB}, ${ALEX})`),
    );
    expect((await as(LINA, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB)))?.rubricVersionId).toBe(V2);
  });
});

// AIV-P2-062: each scenario has its own candidate, so it reads only its own runs. Synthetic cast (personas.md).
const claim = 'built a retrieval eval harness for 3 products';
const answerAt = (level: number) =>
  JSON.stringify({
    links: [
      {
        competencyId: RETRIEVAL,
        strength: 'supporting',
        label: 'claim',
        level,
        limit: 'On the CV only.',
        citations: cite('S1', claim),
      },
    ],
    changes: [],
  });
const recordCv = (candidateId: string, excerpt: string, label = 'CV') =>
  as(ALEX, w1, (ctx) =>
    evidence.recordEvidence(ctx, {
      candidateId,
      source: { kind: 'cv', label, url: null, blobFileId: null, capturedAt: NOW, checkedAt: null, checkMethod: null },
      items: [{ excerpt, excerptSpan: null, provenance: 'claim', strength: 'supporting', limit: CLAIM_LIMIT }],
      synthetic: true,
    }),
  );
const newCandidate = (displayName: string, email: string) =>
  as(ALEX, w1, async (ctx) => {
    const created = await candidates.findOrCreatePerson(ctx, {
      displayName,
      identifiers: [{ type: 'email', value: email }],
      synthetic: true,
    });
    return created.personId;
  });

describe('Feature: Evidence mapping runs in order and stays bounded (AIV-P2-062)', () => {
  // SAFETY: mutation check: removed the advisory lock from mapEvidence -> this test failed
  // SAFETY: mutation check: left the workspace id out of the lock key -> this test failed
  // SAFETY: mutation check: waited on the lock (pg_advisory_xact_lock) instead of rescheduling -> this test failed
  it('Scenario: Concurrent runs keep the newest, and the lock key names the workspace', async () => {
    approved = { [JOB]: V2 };
    const omar = await newCandidate('Omar Al Suwaidi', 'omar.al.suwaidi@example.com');
    await recordCv(omar, claim);

    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: started, resolve: firstStarted } = Promise.withResolvers<void>();
    let calls = 0;
    let inFlight = 0;
    let most = 0;
    // The first run's model call waits until released and answers level 2; any later call would answer level 3.
    const fake = fakeProvider();
    const gated: typeof fake = {
      ...fake,
      languageModel: (deployment) => {
        const n = calls++;
        // The fake's model is a MockLanguageModelV4 (packages/ai providers.ts).
        const model = fakeProvider({ completion: answerAt(n === 0 ? 2 : 3) }).languageModel(
          deployment,
        ) as MockLanguageModelV4;
        const generate = model.doGenerate.bind(model);
        return Object.assign(model, {
          doGenerate: async (options: Parameters<typeof generate>[0]) => {
            most = Math.max(most, ++inFlight);
            try {
              if (n === 0) {
                firstStarted();
                await held;
              }
              return await generate(options);
            } finally {
              inFlight--;
            }
          },
        });
      },
    };
    let tick = NOW.getTime();
    const rescheduled: Envelope[] = [];
    const delays: number[] = [];
    const ordered = createEvidenceMappingHandlers({
      db: app,
      ai: createAiClient({
        provider: gated,
        budget: { spentToday: async () => ({ spent: 0, limit: 10_000_000 }), add: async () => {} },
        sleep: async () => {},
      }),
      approvedRubric: async (_tx, _workspaceId, jobId) => (approved[jobId] ? { id: V2, competencies } : null),
      applications: { jobsForCandidate: async () => [], candidatesForJob: async () => [] },
      readPerson: readPersonAsSystem,
      scheduler: {
        schedule: async (_queue, envelope, at) => {
          rescheduled.push(envelope);
          delays.push(at.getTime() - tick);
          return '1';
        },
        cancel: async () => undefined,
      },
      // Each call a second later, so the order the runs were claimed in shows in createdAt.
      now: () => new Date((tick += 1000)),
    }).find((h) => h.event.type === EvidenceMappingRequestedV1.type);
    if (!ordered) throw new Error('no mapping handler');
    // Three connections: the two runs and the lock probe.
    const pool = createDb(urlFor('aivera_app'), { max: 3 });
    const run = (
      envelope: Envelope = newEnvelope(EvidenceMappingRequestedV1, {
        workspaceId: w1,
        payload: { candidateId: omar, jobId: JOB },
        occurredAt: NOW,
      }),
    ) => withWorkspace(pool, w1, (tx) => ordered.handle(tx, envelope.payload, envelope));
    const tryLock = (workspaceId: string) =>
      withWorkspace(pool, workspaceId, async (tx) => {
        const key = `evidence.mapping:${workspaceId}:${omar}:${JOB}`;
        const [row] = await tx.execute<{ got: boolean }>(
          sql`select pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) as got`,
        );
        return row?.got;
      });
    try {
      const older = run();
      await started;
      // The newer run does not wait on the lock (it would outlast lock_timeout behind a model call): it is rescheduled.
      // Its request comes after the run in flight started (new evidence meanwhile), so that run cannot serve it.
      const later = new Date(NOW.getTime() + 60_000);
      await run(
        newEnvelope(EvidenceMappingRequestedV1, {
          workspaceId: w1,
          payload: { candidateId: omar, jobId: JOB },
          occurredAt: later,
        }),
      );
      expect(rescheduled).toHaveLength(1);
      // AIV-P1-184: not retried at once, and 10 s at most behind the run in flight, keeping its request time.
      expect(delays[0]).toBe(10_000);
      expect(rescheduled[0]?.occurredAt).toBe(later.toISOString());
      expect(await tryLock(w1)).toBe(false);
      expect(await tryLock(w2)).toBe(true);
      release();
      await older;
      const [again] = rescheduled;
      if (!again) throw new Error('not rescheduled');
      await run(again);
    } finally {
      release();
      await pool.$client.end();
    }

    expect(most).toBe(1);
    // The rescheduled run reuses the first run's links (AIV-P1-260): with no new evidence it makes no call and stores
    // nothing new, so the first run stays the newest.
    expect(calls).toBe(1);
    expect(await runsFor(w1, omar, JOB)).toBe(1);
    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, omar, JOB));
    expect(listed.flatMap((i) => i.competencies)).toEqual([{ jobId: JOB, competencyId: RETRIEVAL, level: 2 }]);
  });

  it('Scenario: An oversized source is not truncated silently', async () => {
    approved = { [JOB]: V2 };
    const karim = await newCandidate('Karim Nasser', 'karim.nasser@example.com');
    await recordCv(karim, claim);
    const text = `${claim} `.repeat(11_000);
    expect(text.length).toBeGreaterThan(500_000);
    const { sourceId: long } = await recordCv(karim, text, 'Write-up');
    // Only the CV is sent (as S1); the citation contract rejects any quote of a source that was not.
    completion = answerAt(3);
    await mapNow(w1, karim, JOB);

    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, karim, JOB));
    expect(mapping?.tooLongSourceIds).toEqual([long]);
    const cited = (await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, karim, JOB))).filter(
      (i) => i.competencies.length,
    );
    expect(cited.map((i) => i.sourceId)).not.toContain(long);
    expect(cited).toHaveLength(1);
  });
});

const linkTo = (competencyId: string, quote: string) => ({
  competencyId,
  strength: 'supporting',
  label: 'claim',
  level: 2,
  limit: 'On the CV only.',
  citations: cite('S1', quote),
});
// One CV laid out one short fragment per line, as a PDF extraction gives it.
const recordFragments = (candidateId: string) =>
  as(ALEX, w1, (ctx) =>
    evidence.recordEvidence(ctx, {
      candidateId,
      source: {
        kind: 'cv',
        label: 'CV',
        url: null,
        blobFileId: null,
        capturedAt: NOW,
        checkedAt: null,
        checkMethod: null,
      },
      items: ['QA Automation Engineer', 'Wrote the Playwright suite', 'Ran it in CI'].map((excerpt) => ({
        excerpt,
        excerptSpan: null,
        provenance: 'claim' as const,
        strength: 'supporting' as const,
        limit: CLAIM_LIMIT,
      })),
      synthetic: true,
    }),
  );
describe("Feature: One uncited link no longer wipes out a candidate's mapped evidence (AIV-P1-156)", () => {
  // SAFETY: mutation check: stored uncitedLinkCount 0 in mapEvidence -> this test failed
  it('Scenario: A link whose quote is not in the CV is dropped and the others are kept', async () => {
    approved = { [JOB]: V2 };
    const imran = await newCandidate('Imran Qureshi', 'imran.qureshi@example.com');
    await recordFragments(imran);
    completion = JSON.stringify({
      links: [
        linkTo(RETRIEVAL, 'Wrote the Playwright suite'),
        linkTo(PYTHON, 'Ran it in CI'),
        // Joined from two separate lines: not in the source, so dropped, never re-quoted.
        linkTo(COST, 'Wrote the Playwright suite in CI'),
      ],
      changes: [],
    });
    await mapNow(w1, imran, JOB);

    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, imran, JOB));
    expect(mapping?.uncitedLinkCount).toBe(1);
    const linked = (await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, imran, JOB))).filter(
      (i) => i.competencies.length,
    );
    expect(linked.map((i) => [i.excerpt, i.competencies[0]?.competencyId]).toSorted()).toEqual(
      [
        ['Ran it in CI', PYTHON],
        ['Wrote the Playwright suite', RETRIEVAL],
      ].toSorted(),
    );
    // The run and its event carry no quote: the count is the only trace of the dropped link.
    const [run] = await rows(w1, sql`select * from evidence.mapping where id = ${mapping?.id ?? ''}`);
    const [event] = await rows(
      w1,
      sql`select payload from evidence.outbox where payload->>'mappingId' = ${mapping?.id ?? ''}`,
    );
    expect(JSON.stringify([run, event])).not.toMatch(/Playwright suite in CI|Imran|Qureshi/);
  });

  it('Scenario: Every link dropped still stores the run, with its count and no link', async () => {
    approved = { [JOB]: V2 };
    const noura = await newCandidate('Noura Al Ketbi', 'noura.al.ketbi@example.com');
    await recordFragments(noura);
    completion = JSON.stringify({
      links: [linkTo(RETRIEVAL, 'Wrote the Playwright suite in CI'), linkTo(PYTHON, 'Led a team of 12')],
      changes: [],
    });
    await mapNow(w1, noura, JOB);

    expect((await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, noura, JOB)))?.uncitedLinkCount).toBe(2);
    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, noura, JOB));
    expect(listed.filter((i) => i.competencies.length)).toEqual([]);
    // The recorded CV lines stay, unlinked: nothing about her is hidden.
    expect(listed).toHaveLength(3);
  });
});

const failedFor = (workspaceId: string, candidateId: string) =>
  as(ALEX, workspaceId, (ctx) => evidence.listCvStatuses(ctx, JOB, [candidateId]));
const mappingRequests = (candidateId: string) =>
  rows(
    w1,
    sql`select id from evidence.outbox where type = 'EvidenceMappingRequested.v1'
      and payload->>'candidateId' = ${candidateId} and payload->>'jobId' = ${JOB}`,
  );

const failuresCounted = (workspaceId: string) =>
  rows(workspaceId, sql`select count(*)::int as n from evidence.mapping_failure`).then((r) => r[0]?.['n']);

// A publish that throws before any query, so the transaction is not aborted and keeps every lock it took (a database
// error would abort it and free them).
const refusingPublish = (tx: Tx): Tx =>
  new Proxy(tx, {
    get: (target, key) =>
      key === 'insert'
        ? (table: Parameters<Tx['insert']>[0]) => {
            if (getTableName(table) === 'outbox') throw new Error('publish refused');
            return target.insert(table);
          }
        : Reflect.get(target, key),
  });

describe('Feature: A mapping that fails permanently shows "could not assess" with retry (AIV-P1-165)', () => {
  // SAFETY: mutation check: removed the own-transaction write of the failure in createEvidenceMappingHandlers -> this
  // test failed (mappingFailed false)
  it('Scenario: the failed state is written outside the rolled-back transaction, so it is never lost', async () => {
    approved = { [JOB]: V2 };
    const hala = await newCandidate('Hala Saleh', 'hala.saleh@example.com');
    await recordFragments(hala);
    completion = '{}';
    try {
      await expect(mapNow(w1, hala, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      completion = '{}';
    }
    // The delivery rolled back: no run. The failure is there all the same.
    expect(await rows(w1, sql`select id from evidence.mapping where candidate_id = ${hala}`)).toEqual([]);
    expect((await failedFor(w1, hala))[0]?.mappingFailed).toBe('failed');
  });

  // SAFETY: mutation check: moved clearFailure back before publishMapped in mapEvidence -> this test failed (the failure
  // write waited out lock_timeout on the uncommitted delete and threw 55P03; failed_at kept the old time)
  it('Scenario: a run that maps but fails to publish still records its failure, with the real error', async () => {
    approved = { [JOB]: V2 };
    const rania = await newCandidate('Rania Mansour', 'rania.mansour@example.com');
    await recordFragments(rania);
    await admin.execute(sql`insert into evidence.mapping_failure (workspace_id, candidate_id, job_id, failed_at)
      values (${w1}, ${rania}, ${JOB}, '2026-01-01T00:00:00Z')`);
    completion = JSON.stringify({ links: [linkTo(RETRIEVAL, 'Wrote the Playwright suite')], changes: [] });
    const envelope = newEnvelope(EvidenceMappingRequestedV1, {
      workspaceId: w1,
      payload: { candidateId: rania, jobId: JOB },
      occurredAt: NOW,
    });
    try {
      await expect(
        withWorkspace(app, w1, (tx) =>
          handlerFor(EvidenceMappingRequestedV1.type).handle(refusingPublish(tx), envelope.payload, envelope),
        ),
      ).rejects.toThrow('publish refused');
    } finally {
      completion = '{}';
    }
    expect(await rows(w1, sql`select id from evidence.mapping where candidate_id = ${rania}`)).toEqual([]);
    const [failure] = await rows(
      w1,
      sql`select failed_at, reason from evidence.mapping_failure where candidate_id = ${rania} and job_id = ${JOB}`,
    );
    expect(new Date(String(failure?.['failed_at']))).toEqual(NOW);
    // AIV-P1-167: a last delivery's error that is not a refusal keeps "failed", and its retry.
    expect(failure?.['reason']).toBe('failed');
  });

  it('a row written with no reason, as before AIV-P1-167, reads "failed"', async () => {
    const nadia = await newCandidate('Nadia Haddad', 'nadia.haddad@example.com');
    await admin.execute(sql`insert into evidence.mapping_failure (workspace_id, candidate_id, job_id, failed_at)
      values (${w1}, ${nadia}, ${JOB}, '2026-01-01T00:00:00Z')`);
    expect((await failedFor(w1, nadia))[0]?.mappingFailed).toBe('failed');
  });

  // SAFETY: mutation check: wrote 'failed' for ContentFiltered in createEvidenceMappingHandlers -> this test failed
  // (reason failed)
  it('Scenario: a mapping the content filter refuses is recorded "refused" after one model request, charged nothing (AIV-P1-167)', async () => {
    approved = { [JOB]: V2 };
    const maria = await newCandidate('Maria Santos', 'maria.santos.refused@example.com');
    await recordFragments(maria);
    refused = true;
    modelRequests = 0;
    charged = 0;
    try {
      await expect(mapNow(w1, maria, JOB)).rejects.toMatchObject({
        name: 'PermanentFailure',
        reason: 'ContentFiltered',
      });
    } finally {
      refused = false;
    }
    expect(modelRequests).toBe(1);
    expect(charged).toBe(0);
    expect((await failedFor(w1, maria))[0]?.mappingFailed).toBe('refused');

    // A later run that maps ends it, as for any failure.
    completion = JSON.stringify({ links: [linkTo(RETRIEVAL, 'Wrote the Playwright suite')], changes: [] });
    try {
      await mapNow(w1, maria, JOB);
    } finally {
      completion = '{}';
    }
    expect((await failedFor(w1, maria))[0]?.mappingFailed).toBeNull();
  });

  it.each([
    ['an answer off the schema', '{}'],
    [
      'an answer whose link cites nothing',
      JSON.stringify({
        links: [
          {
            competencyId: RETRIEVAL,
            strength: 'strong',
            label: 'submitted',
            level: 4,
            limit: 'x',
            citations: [],
          },
        ],
        changes: [],
      }),
    ],
  ])('Scenario Outline: %s is recorded "failed", with its retry (AIV-P1-167)', async (_, answer) => {
    approved = { [JOB]: V2 };
    const sara2 = await newCandidate('Sara Al Qahtani', `sara.${answer.length}@example.com`);
    await recordFragments(sara2);
    completion = answer;
    try {
      await expect(mapNow(w1, sara2, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      completion = '{}';
    }
    expect((await failedFor(w1, sara2))[0]?.mappingFailed).toBe('failed');
  });

  // SAFETY: mutation check: retryMapping called clearFailure with no reason -> this test failed (the refused row was
  // deleted and a mapping queued)
  it('Scenario: the server refuses a retry of a refused mapping, whatever the UI shows (AIV-P1-167)', async () => {
    approved = { [JOB]: V2 };
    const huda = await newCandidate('Huda Al Mansoori', 'huda.refused@example.com');
    await recordFragments(huda);
    refused = true;
    try {
      await expect(mapNow(w1, huda, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      refused = false;
    }
    const before = (await mappingRequests(huda)).length;
    await expect(as(ALEX, w1, (ctx) => evidence.retryMapping(ctx, huda, JOB))).rejects.toMatchObject({
      code: 'not_retryable',
    });
    expect((await failedFor(w1, huda))[0]?.mappingFailed).toBe('refused');
    expect(await mappingRequests(huda)).toHaveLength(before);
    expect(
      await rows(w1, sql`select id from audit.entry where action = 'evidence.retried' and subject_id = ${huda}`),
    ).toEqual([]);
  });

  // SAFETY: mutation check: dropped the audit call from retryMapping -> this test failed (no evidence.retried entry)
  // SAFETY: mutation check: made clearFailure always return true -> this test failed (a second retry queued again)
  it('Scenario: "Try again" re-runs the assessment for that candidate and job only, audited; a second retry writes nothing', async () => {
    approved = { [JOB]: V2 };
    // Not the concurrency test's Omar: his newest run is stamped after NOW, so it would serve this request (AIV-P1-184).
    const omar = await newCandidate('Omar Al Suwaidi', 'omar.al.suwaidi.retry@example.com');
    await recordFragments(omar);
    completion = '{}';
    await expect(mapNow(w1, omar, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    const before = (await mappingRequests(omar)).length;

    await as(ALEX, w1, (ctx) => evidence.retryMapping(ctx, omar, JOB));
    expect(await mappingRequests(omar)).toHaveLength(before + 1);
    expect((await failedFor(w1, omar))[0]?.mappingFailed).toBeNull();
    const [entry] = await rows(
      w1,
      sql`select actor_id, after from audit.entry where action = 'evidence.retried' and subject_id = ${omar}`,
    );
    expect(entry).toMatchObject({ actor_id: ALEX, after: { status: 'pending', jobId: JOB } });

    await expect(as(ALEX, w1, (ctx) => evidence.retryMapping(ctx, omar, JOB))).rejects.toMatchObject({
      code: 'not_retryable',
    });
    expect(await mappingRequests(omar)).toHaveLength(before + 1);

    // The queued run maps, which ends the failure for good.
    completion = JSON.stringify({ links: [linkTo(RETRIEVAL, 'Wrote the Playwright suite')], changes: [] });
    await mapNow(w1, omar, JOB);
    expect((await failedFor(w1, omar))[0]?.mappingFailed).toBeNull();
  });

  // SAFETY: mutation check: authorized retryMapping with 'candidate.view' -> this test failed (the interviewer retried)
  it('Scenario: an interviewer granted the job cannot retry, and nothing is queued', async () => {
    approved = { [JOB]: V2 };
    const priya = await newCandidate('Priya Nair', 'priya.nair@example.com');
    await recordFragments(priya);
    completion = '{}';
    await expect(mapNow(w1, priya, JOB)).rejects.toBeInstanceOf(PermanentFailure);
    const before = (await mappingRequests(priya)).length;
    // Granted the job, so she may read the candidate: only retrying is refused.
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`insert into workspaces.job_grant (id, workspace_id, user_id, job_id, granted_by)
        select gen_random_uuid(), ${w1}, ${LINA}, ${JOB}, ${ALEX}
        where not exists (select 1 from workspaces.job_grant where user_id = ${LINA} and job_id = ${JOB})`),
    );
    expect((await as(LINA, w1, (ctx) => evidence.listCvStatuses(ctx, JOB, [priya])))[0]?.mappingFailed).toBe('failed');
    await expect(as(LINA, w1, (ctx) => evidence.retryMapping(ctx, priya, JOB))).rejects.toThrow(ForbiddenError);
    expect(await mappingRequests(priya)).toHaveLength(before);
    expect((await failedFor(w1, priya))[0]?.mappingFailed).toBe('failed');
  });

  // SAFETY: mutation check: dropped the audit call from reassess -> this test failed (no evidence.retried entry)
  it('Scenario: "Re-assess" queues a new mapping for a candidate already mapped, each time, audited', async () => {
    approved = { [JOB]: V2 };
    const maria = await newCandidate('Maria Santos', 'maria.santos@example.com');
    await recordFragments(maria);
    completion = JSON.stringify({ links: [linkTo(RETRIEVAL, 'Wrote the Playwright suite')], changes: [] });
    try {
      await mapNow(w1, maria, JOB);
    } finally {
      completion = '{}';
    }
    const before = (await mappingRequests(maria)).length;

    await as(ALEX, w1, (ctx) => evidence.reassess(ctx, maria, JOB));
    await as(ALEX, w1, (ctx) => evidence.reassess(ctx, maria, JOB));
    expect(await mappingRequests(maria)).toHaveLength(before + 2);
    const entries = await rows(
      w1,
      sql`select actor_id, before, after from audit.entry where action = 'evidence.retried' and subject_id = ${maria}`,
    );
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      actor_id: ALEX,
      before: { mappingFailed: false },
      after: { status: 'pending', jobId: JOB },
    });
  });

  // SAFETY: mutation check: authorized reassess with 'candidate.view' -> this test failed (the interviewer re-assessed)
  it('Scenario: an interviewer granted the job cannot re-assess, and nothing is queued', async () => {
    approved = { [JOB]: V2 };
    const arjun = await newCandidate('Arjun Menon', 'arjun.menon@example.com');
    await recordFragments(arjun);
    await withWorkspace(app, w1, (tx) =>
      tx.execute(sql`insert into workspaces.job_grant (id, workspace_id, user_id, job_id, granted_by)
        select gen_random_uuid(), ${w1}, ${LINA}, ${JOB}, ${ALEX}
        where not exists (select 1 from workspaces.job_grant where user_id = ${LINA} and job_id = ${JOB})`),
    );
    const before = (await mappingRequests(arjun)).length;
    await expect(as(LINA, w1, (ctx) => evidence.reassess(ctx, arjun, JOB))).rejects.toThrow(ForbiddenError);
    expect(await mappingRequests(arjun)).toHaveLength(before);
  });

  // SAFETY: mutation check: dropped the `if (!job)` refusal from reassess -> this test failed (an admin queued a mapping
  // for a job the candidate never applied to)
  it('Scenario: re-assessing against a job the candidate never applied to is refused, and nothing is queued', async () => {
    approved = { [JOB]: V2 };
    const rana = await newCandidate('Rana Khoury', 'rana.khoury@example.com');
    const unapplied = createEvidence(
      workspaces,
      createAudit(app),
      () => NOW,
      async () => null,
    );
    await expect(as(ALEX, w1, (ctx) => unapplied.reassess(ctx, rana, JOB))).rejects.toMatchObject({
      code: 'not_found',
    });
    expect(await mappingRequests(rana)).toHaveLength(0);
  });

  // SAFETY: mutation check: set the mapping_failure policy to true -> this test failed (w2 counted w1's failures)
  it('another workspace reads none of the failures with no repository filter (row-level security)', async () => {
    expect(await failuresCounted(w1)).toBeGreaterThan(0);
    expect(await failuresCounted(w2)).toBe(0);
  });
});

describe("Feature: A person's linked interview summary is never mapped again (AIV-P1-115)", () => {
  // SAFETY: mutation check: skipped every interview_note item again (the competency-link condition removed) -> this test
  // failed (the unlinked notes were never sent, so nothing linked them to Arabic)
  it('Scenario: An unlinked interview note is mapped like any source, a linked summary is left as the person linked it', async () => {
    approved = { [JOB]: V2 };
    const huda = await newCandidate('Huda Al Mansoori', 'huda.almansoori@example.com');
    const notes = 'built the Arabic OCR pipeline and its 300-page test set';
    await as(ALEX, w1, (ctx) =>
      evidence.recordEvidence(ctx, {
        candidateId: huda,
        source: {
          kind: 'interview_note',
          label: 'Round 1 notes',
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: null,
          checkMethod: null,
        },
        items: [{ excerpt: notes, excerptSpan: null, provenance: 'claim', strength: 'supporting', limit: CLAIM_LIMIT }],
        synthetic: true,
      }),
    );
    const summary = 'walked through the retrieval eval set she graded';
    const { itemIds } = await as(ALEX, w1, (ctx) =>
      evidence.recordInterviewSummary(ctx, {
        candidateId: huda,
        jobId: JOB,
        writtenAt: NOW,
        items: [{ competencyId: RETRIEVAL, excerpt: summary, strength: 'medium', level: 3 }],
        synthetic: true,
      }),
    );
    // Only the unlinked notes are sent, as S1.
    completion = JSON.stringify({
      links: [
        {
          competencyId: ARABIC,
          strength: 'supporting',
          label: 'claim',
          level: 2,
          limit: 'In the interview notes only.',
          citations: cite('S1', notes),
        },
      ],
      changes: [],
    });
    await mapNow(w1, huda, JOB);

    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, huda, JOB));
    expect(listed.filter((i) => i.excerpt === notes).flatMap((i) => i.competencies)).toEqual([
      { jobId: JOB, competencyId: ARABIC, level: 2 },
    ]);
    // The summary keeps the one item and link the person confirmed.
    expect(listed.filter((i) => i.excerpt === summary).map((i) => [i.id, i.competencies])).toEqual([
      [itemIds[0], [{ jobId: JOB, competencyId: RETRIEVAL, level: 3 }]],
    ]);
  });
});

/** A CV claim link from the fake model, on the one source S1. */
const skillCaseLink = (competencyId: string, quote: string) => ({
  competencyId,
  strength: 'supporting',
  label: 'claim',
  level: 2,
  limit: 'On her CV only.',
  citations: cite('S1', quote),
});

describe('Feature: A bare skills-list word is not a claim to prove (AIV-P1-172)', () => {
  // SAFETY: mutation check: removed `!isSkillMention(i)` from mapEvidence -> this test failed (the skill lines were sent
  // as S1, so the fake model's links to "bilingual" and "Azure OpenAI" were stored and the request asked about them)
  it.each([
    ['bilingual', ARABIC],
    ['Azure OpenAI', RETRIEVAL],
  ])(
    'Scenario Outline: "%s" stays a skill mention, never mapped and never in an evidence request',
    async (token, competencyId) => {
      approved = { [JOB]: V2 };
      const rana = await newCandidate('Rana Malik', `rana.malik.${competencyId.slice(-4)}@example.com`);
      const statement = 'kept p95 latency of the support assistant under 300 ms';
      await as(ALEX, w1, (ctx) =>
        evidence.recordEvidence(ctx, {
          candidateId: rana,
          source: {
            kind: 'cv',
            label: 'CV',
            url: null,
            blobFileId: null,
            capturedAt: NOW,
            checkedAt: null,
            checkMethod: null,
          },
          items: [
            { excerpt: statement, excerptSpan: null, provenance: 'claim', strength: 'claim', limit: CLAIM_LIMIT },
            { excerpt: token, excerptSpan: null, provenance: 'claim', strength: 'claim', limit: CV_SKILL_LIMIT },
          ],
          synthetic: true,
        }),
      );
      // A model that maps the bare word anyway, as the dev dry run saw ("bilingual" -> Arabic language proficiency).
      completion = JSON.stringify({
        links: [skillCaseLink(COST, statement), skillCaseLink(competencyId, token)],
        changes: [],
      });
      await mapNow(w1, rana, JOB);

      const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, rana, JOB));
      // Kept on the record as a skill mention, with no competency.
      expect(listed.filter((i) => i.excerpt === token).map((i) => [i.limit, i.competencies])).toEqual([
        [CV_SKILL_LIMIT, []],
      ]);
      // The statement beside it is mapped as before; the link to the bare word is dropped as uncited, since it was never sent.
      expect(listed.filter((i) => i.excerpt === statement).flatMap((i) => i.competencies)).toEqual([
        { jobId: JOB, competencyId: COST, level: 2 },
      ]);
      const request = await as(ALEX, w1, (ctx) => evidence.createDraftRequest(ctx, { candidateId: rana, jobId: JOB }));
      expect(request.items.map((i) => i.claim)).toEqual([statement]);
    },
  );
});

// AIV-P1-184: mapping requests for one workspace, candidate and job coalesce into the run that serves them.
const mapAt = (workspaceId: string, candidateId: string, jobId: string, occurredAt: Date) => {
  const envelope = newEnvelope(EvidenceMappingRequestedV1, {
    workspaceId,
    payload: { candidateId, jobId },
    occurredAt,
  });
  return withWorkspace(app, workspaceId, (tx) =>
    handlerFor(EvidenceMappingRequestedV1.type).handle(tx, envelope.payload, envelope),
  );
};
const runsFor = async (workspaceId: string, candidateId: string, jobId: string) =>
  (
    await rows(
      workspaceId,
      sql`select id from evidence.mapping where candidate_id = ${candidateId} and job_id = ${jobId}`,
    )
  ).length;
/** Requested before the handler's clock (NOW) by more than the clock-skew margin. */
const EARLIER = new Date(NOW.getTime() - 10_000);

describe("Feature: A candidate's score arrives sooner after her CV (AIV-P1-184)", () => {
  // SAFETY: mutation check: servedBy always false (no coalescing) -> this test failed (4 runs for Maria)
  it('Scenario: Mapping requests for one candidate and job are coalesced: one run in flight and one follow-up of the 3 new sources; another candidate is not held back', async () => {
    approved = { [JOB]: V1 };
    const claims = [
      'ran the eval harness weekly',
      'wrote the retrieval scorer',
      'kept the regression gate',
      'ported the index',
    ];
    const maria = await newCandidate('Maria Santos', 'maria.santos.inflight@example.com');
    const rana = await newCandidate('Rana Haddad', 'rana.haddad.inflight@example.com');
    await recordCv(maria, claims[0] ?? '');
    await recordCv(rana, claim);
    const { promise: held, resolve: release } = Promise.withResolvers<void>();
    const { promise: started, resolve: firstStarted } = Promise.withResolvers<void>();
    const sentPrompts: string[] = [];
    const fake = fakeProvider();
    const gated: typeof fake = {
      ...fake,
      languageModel: (deployment) => {
        const model = fakeProvider({ completion: answerAt(3) }).languageModel(deployment) as MockLanguageModelV4;
        const generate = model.doGenerate.bind(model);
        return Object.assign(model, {
          doGenerate: async (options: Parameters<typeof generate>[0]) => {
            const n = sentPrompts.push(JSON.stringify(options.prompt)) - 1;
            if (n === 0) {
              firstStarted();
              await held;
            }
            return generate(options);
          },
        });
      },
    };
    let tick = NOW.getTime();
    const rescheduled: Envelope[] = [];
    const handler = createEvidenceMappingHandlers({
      db: app,
      ai: createAiClient({
        provider: gated,
        budget: { spentToday: async () => ({ spent: 0, limit: 10_000_000 }), add: async () => {} },
        sleep: async () => {},
      }),
      approvedRubric: async (_tx, _workspaceId, jobId) => (approved[jobId] ? { id: V1, competencies } : null),
      applications: { jobsForCandidate: async () => [], candidatesForJob: async () => [] },
      readPerson: readPersonAsSystem,
      scheduler: { schedule: async (_q, envelope) => (rescheduled.push(envelope), '1'), cancel: async () => undefined },
      now: () => new Date((tick += 1000)),
    }).find((h) => h.event.type === EvidenceMappingRequestedV1.type);
    if (!handler) throw new Error('no mapping handler');
    const pool = createDb(urlFor('aivera_app'), { max: 3 });
    const deliver = (envelope: Envelope) =>
      withWorkspace(pool, w1, (tx) => handler.handle(tx, envelope.payload, envelope));
    const request = (candidateId: string) =>
      newEnvelope(EvidenceMappingRequestedV1, {
        workspaceId: w1,
        payload: { candidateId, jobId: JOB },
        occurredAt: new Date(tick),
      });
    try {
      const first = deliver(request(maria));
      await started;
      // 3 more sources (the repository reads, as CV-kind stand-ins) record while the CV's run is in flight, and each asks for a mapping: all wait behind it.
      for (const [i, label] of ['Repository one', 'Repository two', 'Repository three'].entries()) {
        await recordCv(maria, claims[i + 1] ?? '', label);
        await deliver(request(maria));
      }
      expect(rescheduled).toHaveLength(3);
      // Scenario: Requests for different candidates are not held back: Rana's runs at once.
      await deliver(request(rana));
      expect(rescheduled).toHaveLength(3);
      expect(await runsFor(w1, rana, JOB)).toBe(1);
      release();
      await first;
      tick += 5000;
      for (const envelope of rescheduled.splice(0)) await deliver(envelope);
    } finally {
      release();
      await pool.$client.end();
    }
    // One run in flight, one follow-up for Maria (Rana's own run between them): no call per source.
    expect(await runsFor(w1, maria, JOB)).toBe(2);
    expect(sentPrompts).toHaveLength(3);
    const followUp = sentPrompts.at(-1) ?? '';
    // AIV-P1-260: the CV the run in flight mapped is unchanged, so the follow-up sends only the 3 new sources.
    for (const c of claims.slice(1)) expect(followUp).toContain(c);
    expect(followUp).not.toContain(claims[0]);
  });

  // SAFETY: mutation check: left the job out of the newest-run query (mappingStore.newest) -> this test failed
  it('each job maps once for requests a newer run already served (the threshold, two jobs)', async () => {
    approved = { [JOB]: V1, [DESIGN_JOB]: V2 };
    completion = answerAt(3);
    const maria = await newCandidate('Maria Santos', 'maria.santos.coalesce@example.com');
    await recordCv(maria, claim);
    for (const label of ['Repository one', 'Repository two', 'Repository three']) await recordCv(maria, claim, label);
    // The CV and the 3 repository reads each asked for a mapping of both jobs.
    for (const jobId of [JOB, DESIGN_JOB]) for (let i = 0; i < 4; i++) await mapAt(w1, maria, jobId, EARLIER);
    expect([await runsFor(w1, maria, JOB), await runsFor(w1, maria, DESIGN_JOB)]).toEqual([1, 1]);
    // A request made after the newest run started is a follow-up: it runs. Nothing changed since, so it stores no new
    // run (AIV-P1-260) and publishes the newest again.
    const published = () =>
      rows(
        w1,
        sql`select id from evidence.outbox where type = 'EvidenceMapped.v1' and payload->>'candidateId' = ${maria}
          and payload->>'jobId' = ${JOB}`,
      );
    expect(await published()).toHaveLength(1);
    await mapAt(w1, maria, JOB, new Date(NOW.getTime() + 60_000));
    expect(await published()).toHaveLength(2);
    expect(await runsFor(w1, maria, JOB)).toBe(1);
  });

  it('Scenario: A failed run does not swallow the coalesced follow-up', async () => {
    approved = { [JOB]: V1 };
    const paolo = await newCandidate('Paolo Garcia', 'paolo.garcia.coalesce@example.com');
    await recordCv(paolo, claim);
    completion = '{}';
    try {
      await expect(mapAt(w1, paolo, JOB, EARLIER)).rejects.toBeInstanceOf(PermanentFailure);
    } finally {
      completion = answerAt(3);
    }
    await mapAt(w1, paolo, JOB, EARLIER);
    expect(await runsFor(w1, paolo, JOB)).toBe(1);
    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, paolo, JOB));
    expect(mapping?.candidateId).toBe(paolo);
    const failed = await rows(w1, sql`select candidate_id from evidence.mapping_failure where candidate_id = ${paolo}`);
    expect(failed).toEqual([]);
  });

  it('Scenario: Coalescing stays inside the workspace, and the log line carries ids only', async () => {
    approved = { [JOB]: V1 };
    completion = answerAt(3);
    const hessa = await newCandidate('Hessa Al Mazrouei', 'hessa.coalesce@example.com');
    await recordCv(hessa, claim);
    const other = await as(ALEX, w2, async (ctx) => {
      const { personId } = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Hessa Al Mazrouei',
        identifiers: [{ type: 'email', value: 'hessa.coalesce@example.com' }],
        synthetic: true,
      });
      await evidence.recordEvidence(ctx, {
        candidateId: personId,
        source: {
          kind: 'cv',
          label: 'CV',
          url: null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: null,
          checkMethod: null,
        },
        items: [{ excerpt: claim, excerptSpan: null, provenance: 'claim', strength: 'supporting', limit: CLAIM_LIMIT }],
        synthetic: true,
      });
      return personId;
    });
    await mapAt(w1, hessa, JOB, EARLIER);
    const logged = vi.spyOn(log, 'info');
    try {
      await mapAt(w2, other, JOB, EARLIER);
      await mapAt(w2, other, JOB, EARLIER);
      expect([await runsFor(w1, hessa, JOB), await runsFor(w2, other, JOB)]).toEqual([1, 1]);
      const lines = JSON.stringify(logged.mock.calls);
      expect(lines).toContain('evidence mapping coalesced into a newer run');
      for (const leaked of ['Hessa', 'hessa.coalesce', claim]) expect(lines).not.toContain(leaked);
    } finally {
      logged.mockRestore();
    }
  });
});

// AIV-P1-186: a repository read's test plan and spec excerpts are mapped with it, cited by path.
const strong = (competencyId: string, quote: string) => ({
  competencyId,
  strength: 'strong',
  label: 'submitted',
  level: 5,
  limit: 'Shows the plan and specs, not that they run.',
  citations: cite('S1', quote),
});

describe('Feature: Read a test plan and a sample of spec files for testing competencies (AIV-P1-186)', () => {
  // SAFETY: mutation check: dropped the documentSpans cap from guardLinks -> this test failed
  it('Scenario: A test plan alone never reaches Strong or "Confirmed by a second source"; a spec quote keeps the repository cap', async () => {
    const PLAN = 'Refunds are tested first: they move money and fail silently';
    const SPEC = "test('refunds a card payment in full'";
    const hessa = await as(ALEX, w1, async (ctx) => {
      const created = await candidates.findOrCreatePerson(ctx, {
        displayName: 'Hessa Al Mazrouei',
        identifiers: [{ type: 'email', value: 'hessa.al.mazrouei@example.com' }],
        synthetic: true,
      });
      const { sourceId } = await evidence.requestRepositoryRead(ctx, {
        candidateId: created.personId,
        url: 'https://github.com/hessa-credalent-example/checkout-e2e',
        githubLogin: 'hessa-credalent-example',
        emails: [],
        synthetic: true,
      });
      await ctx.tx.execute(sql`update evidence.repository_read set status = 'read', total_commits = 171,
        authored_commits = 148, generated_only_commits = 0, generated_checked = 148, commits_truncated = false,
        files_inspected = 7 where source_id = ${sourceId}`);
      // An earlier read's plan stays as history and is not mapped; the newest read's items share its time.
      for (const [excerpt, span, at] of [
        ['Old plan: nothing about refunds yet.', 'docs/test-plan.md', '2026-10-01T08:00:00Z'],
        ['authored 148 of 171 commits', null, '2026-11-12T08:00:00Z'],
        [`${SPEC}, async ({ page }) => {});`, 'tests/hybrid/refund.spec.ts', '2026-11-12T08:00:00Z'],
        [PLAN, 'docs/test-plan.md', '2026-11-12T08:00:00Z'],
      ])
        await ctx.tx.execute(sql`insert into evidence.item (id, workspace_id, source_id, candidate_id, excerpt,
          excerpt_span, provenance, strength, limit_statement, synthetic, created_at) values (gen_random_uuid(), ${w1},
          ${sourceId}, ${created.personId}, ${excerpt}, ${span}, 'submitted', 'supporting', 'An excerpt.', true, ${at})`);
      return created.personId;
    });
    approved = { [JOB]: V1 };
    const OLD = 'Old plan: nothing about refunds yet.';
    completion = JSON.stringify({
      links: [strong(RETRIEVAL, PLAN), strong(COST, SPEC), strong(ARABIC, OLD)],
      changes: [],
    });
    await mapNow(w1, hessa, JOB);

    const linked = (await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, hessa, JOB))).filter(
      (i) => i.competencies.length,
    );
    expect(
      linked
        .map((i) => [i.competencies[0]?.competencyId, i.excerpt, i.excerptSpan, i.strength, i.provenance])
        .toSorted(),
    ).toEqual(
      // Scenario 1: each link cites its file by path.
      [
        [RETRIEVAL, PLAN, 'docs/test-plan.md', 'medium', 'submitted'],
        // A spec quote is real work on one source: Medium until a second source confirms it (AIV-P1-273).
        [COST, SPEC, 'tests/hybrid/refund.spec.ts', 'medium', 'submitted'],
      ].toSorted(),
    );
    // The older read's plan was never sent, so the quote of it is not in the source and is dropped.
    expect(linked.map((i) => i.excerpt)).not.toContain(OLD);
  });
});

describe('Feature: A STRONG skill grade backs its competency with no model citation (AIV-P1-258)', () => {
  it('Scenario: the grade line is stored as Candidate-submitted evidence for the graded competency', async () => {
    approved = { [JOB]: V1 };
    // Two Python code files in Sara's repository (clear authorship, her login): Python graded STRONG (code_files).
    await as(ALEX, w1, async (ctx) => {
      for (const [position, path] of [
        [0, 'src/score.py'],
        [1, 'src/report.py'],
      ] as const)
        await ctx.tx.execute(sql`insert into evidence.repository_skill_signal
          (workspace_id, source_id, position, skill, path, kind, weight, detail)
          values (${w1}, ${repositorySource}, ${position}, 'Python', ${path}, 'path', 'code', 'Python source file')`);
    });
    // The model cites nothing for Python.
    completion = saraAnswer();
    await mapNow(w1, sara, JOB);

    const listed = await as(ALEX, w1, (ctx) => evidence.listEvidenceForCandidate(ctx, sara, JOB));
    const python = listed.filter((i) => i.competencies.some((c) => c.competencyId === PYTHON));
    expect(python.map((i) => [i.competencies, i.excerpt, i.strength, i.provenance])).toEqual([
      // AIV-P1-273, "One repository alone is stored Medium": the STRONG grade is the same single source, so it is
      // stored Medium at level 4 (Medium's cap) until an independent source corroborates it.
      [
        [{ jobId: JOB, competencyId: PYTHON, level: 4 }],
        'Skill signal Python: STRONG (code_files)',
        'medium',
        'submitted',
      ],
    ]);
    expect(python[0]?.limit).toBe(
      'Real work with clear authorship, not yet checked by a second source: Medium until an independent source confirms it.',
    );
    // Python is backed now, so it is no longer a gap.
    const mapping = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, sara, JOB));
    expect(mapping?.gaps.map((g) => g.competencyId)).not.toContain(PYTHON);
  });
});

// AIV-P1-260 helpers.
const sha256 = (input: string) => createHash('sha256').update(input).digest('hex');
const cvLine = 'built the flaky-test quarantine for the checkout suite';
/** The fake model's answer for one source, S1, at `level`: run-to-run noise in level and limit. */
const answerFor = (quote: string, level: number) =>
  JSON.stringify({
    links: [
      {
        competencyId: RETRIEVAL,
        strength: 'supporting',
        label: 'claim',
        level,
        limit: `On the CV only (${level}).`,
        citations: cite('S1', quote),
      },
    ],
    changes: [{ competencyId: RETRIEVAL, text: `Ask for the suite's run history (${level}).` }],
  });
/** The newest run's links as stored: competency, source, excerpt, strength, level, provenance and limit. */
const stored = async (candidateId: string) =>
  rows(
    w1,
    sql`select l.competency_id, i.source_id, i.excerpt, i.strength, l.level, i.provenance, i.limit_statement
      from evidence.item i join evidence.competency_link l on l.workspace_id = i.workspace_id and l.item_id = i.id
      where i.mapping_id = (select id from evidence.mapping where candidate_id = ${candidateId}
        order by created_at desc, id desc limit 1)
      order by l.competency_id, i.source_id, i.excerpt`,
  );

describe('Feature: A re-assess with no new evidence gives the same scores and the same rank (AIV-P1-260)', () => {
  // SAFETY: mutation check: sent every source to the model whatever its fingerprint (unchanged = empty) -> this test failed
  // SAFETY: mutation check: stored a new run when the digest matched the newest run's -> this test failed (8 runs)
  // SAFETY: mutation check: fingerprinted with a fixed prompt version in mapEvidence -> this test failed
  it('Scenario: Eight re-assesses with no new evidence change nothing', async () => {
    approved = { [JOB]: V1 };
    const kristine = await newCandidate('Kristine Dela Cruz', 'kristine.dela.cruz.reuse@example.com');
    await recordCv(kristine, cvLine);
    completion = answerFor(cvLine, 1);
    await mapNow(w1, kristine, JOB);
    const first = await stored(kristine);
    const firstChanges = (await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, kristine, JOB)))?.changes;
    expect(first).toMatchObject([{ excerpt: cvLine, strength: 'supporting', level: 1, provenance: 'claim' }]);

    const requestsBefore = modelRequests;
    for (let run = 2; run <= 8; run++) {
      // The model would answer differently every time; it is never asked.
      completion = answerFor(cvLine, run % 2 ? 2 : 3);
      await mapNow(w1, kristine, JOB);
      expect(await stored(kristine)).toEqual(first);
    }
    expect(modelRequests).toBe(requestsBefore);
    // Nothing changed, so nothing new is stored: the newest run stands, with its items, and each re-assess publishes it
    // again for the assessment, which re-scores the same items and stores no new result (assessment's sameResult).
    expect(await runsFor(w1, kristine, JOB)).toBe(1);
    const [{ id: runId } = { id: '' }] = await rows(
      w1,
      sql`select id from evidence.mapping where candidate_id = ${kristine}`,
    );
    const published = await rows(
      w1,
      sql`select payload from evidence.outbox where type = 'EvidenceMapped.v1' and payload->>'mappingId' = ${String(runId)}`,
    );
    expect(published).toHaveLength(8);
    // "What would change this" keeps the first run's wording too.
    const last = await as(ALEX, w1, (ctx) => evidence.getEvidenceMapping(ctx, kristine, JOB));
    expect(last?.changes.map((c) => c.text)).toEqual(firstChanges?.map((c) => c.text));
    // The claim still counts zero: a claim at Supporting widens "up to" only (the assessment reads exactly these links).
    expect(first.every((l) => l['provenance'] === 'claim')).toBe(true);
    // The fingerprint is a hash; the stored run holds spans, not the CV's words.
    const [run] = await rows(w1, sql`select sources from evidence.mapping where candidate_id = ${kristine} limit 1`);
    const sources = run?.['sources'] as { fingerprint: string }[];
    // Over exactly what the model saw (a CV is labelled by its kind), the rubric version and the mapping prompt version.
    expect(sources.map((s) => s.fingerprint)).toEqual([
      sha256(JSON.stringify([V1, MAP_TO_COMPETENCY_VERSION, `cv\n${cvLine}`])),
    ]);
    expect(JSON.stringify(sources)).not.toContain('flaky');
    // Row-level security alone: another workspace reads none of her runs' fingerprints.
    expect(await rows(w2, sql`select sources from evidence.mapping where candidate_id = ${kristine}`)).toEqual([]);
  });

  it('Scenario: A new source is mapped on its own, and earlier links are kept', async () => {
    approved = { [JOB]: V1 };
    const lukas = await newCandidate('Lukas Schmidt', 'lukas.schmidt.reuse@example.com');
    await recordCv(lukas, cvLine);
    completion = answerFor(cvLine, 1);
    await mapNow(w1, lukas, JOB);
    const cv = await stored(lukas);

    // His repository is read: 96 of 101 commits are his (clear authorship, his login).
    const repoLine = 'authored 96 of 101 commits';
    await as(ALEX, w1, async (ctx) => {
      const { sourceId } = await evidence.requestRepositoryRead(ctx, {
        candidateId: lukas,
        url: 'https://github.com/lukas-credalent-example/flaky-hunter',
        githubLogin: 'lukas-credalent-example',
        emails: [],
        synthetic: true,
      });
      await ctx.tx.execute(sql`update evidence.repository_read set status = 'read', total_commits = 101,
        authored_commits = 96, generated_only_commits = 0, generated_checked = 96, commits_truncated = false,
        files_inspected = 12 where source_id = ${sourceId}`);
      await ctx.tx.execute(sql`insert into evidence.item (id, workspace_id, source_id, candidate_id, excerpt,
        provenance, strength, limit_statement, synthetic, created_at) values (gen_random_uuid(), ${w1}, ${sourceId},
        ${lukas}, ${repoLine}, 'submitted', 'medium', 'Measured from the commit history.', true, ${NOW.toISOString()})`);
    });
    completion = JSON.stringify({
      links: [
        {
          competencyId: RETRIEVAL,
          strength: 'medium',
          label: 'submitted',
          level: 3,
          limit: 'Shows the suite, not how flaky tests were found.',
          citations: cite('S1', repoLine),
        },
      ],
      changes: [],
    });
    prompts.length = 0;
    await mapNow(w1, lukas, JOB);
    expect(mappingPrompts()).toHaveLength(1);
    expect(mappingPrompts()[0]).toContain('flaky-hunter');
    expect(mappingPrompts()[0]).not.toContain(cvLine);
    const after = await stored(lukas);
    // The CV claim is exactly as it was; the backed score can move only by the repository's own link.
    expect(after.filter((l) => l['excerpt'] === cvLine)).toEqual(cv);
    expect(after.filter((l) => l['excerpt'] !== cvLine)).toMatchObject([
      { excerpt: repoLine, provenance: 'submitted', strength: 'medium', level: 3 },
    ]);
  });

  it('Scenario: Everything is mapped again when the hiring owner approves a new rubric version', async () => {
    approved = { [JOB]: V1 };
    const hala = await newCandidate('Hala Saleh', 'hala.saleh.reuse@example.com');
    await recordCv(hala, cvLine);
    await recordCv(hala, 'quarantined 41 flaky specs', 'Repository one');
    completion = answerFor(cvLine, 1);
    await mapNow(w1, hala, JOB);
    approved = { [JOB]: V2 };
    prompts.length = 0;
    await mapNow(w1, hala, JOB);
    expect(mappingPrompts()).toHaveLength(1);
    expect(mappingPrompts()[0]).toContain(cvLine);
    expect(mappingPrompts()[0]).toContain('quarantined 41 flaky specs');
  });

  // SAFETY: mutation check: fingerprinted the source's label and excerpts only (grade and citation lines left out) -> this test failed
  it('Scenario: A source whose read changed is mapped again, and her CV links are kept', async () => {
    approved = { [JOB]: V1 };
    // Sara's repository and CV, mapped once; the CV line is S2.
    completion = saraAnswer();
    await mapNow(w1, sara, JOB);
    const cvLinks = (await stored(sara)).filter((l) => l['excerpt'] === 'cut cost per request by 40%');
    expect(cvLinks).toHaveLength(1);
    // The repository is read again: one more Python file, so its grade's citation lines change.
    await as(ALEX, w1, (ctx) =>
      ctx.tx.execute(sql`insert into evidence.repository_skill_signal
        (workspace_id, source_id, position, skill, path, kind, weight, detail)
        values (${w1}, ${repositorySource}, 2, 'Python', 'src/rank.py', 'path', 'code', 'Python source file')`),
    );
    completion = answerFor('authored 412 of 460 commits', 3);
    prompts.length = 0;
    await mapNow(w1, sara, JOB);
    expect(mappingPrompts()).toHaveLength(1);
    expect(mappingPrompts()[0]).toContain('src/rank.py');
    expect(mappingPrompts()[0]).not.toContain('cut cost per request by 40%');
    expect((await stored(sara)).filter((l) => l['excerpt'] === 'cut cost per request by 40%')).toEqual(cvLinks);
  });
});
