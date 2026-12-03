import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAiClient, fakeProvider, memoryTokenBudget } from '@credalent/ai';
import type { AssessmentContract } from '@credalent/assessment';
import { createAssessment, createGuideDrafter } from '@credalent/assessment/composition';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace, readPersonAsSystem } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db, type Envelope } from '@credalent/db';
import { createConsumer, type Delivery } from '@credalent/db/consumer';
import type { EvidenceContract } from '@credalent/evidence';
import {
  createEvidence,
  readEvidenceChangesAsSystem,
  readEvidenceForJobAsSystem,
} from '@credalent/evidence/composition';
import type { IntakeContract } from '@credalent/intake';
import { createCandidateJobResolver, createIntake, findApplication } from '@credalent/intake/composition';
import type { InterviewsContract } from '@credalent/interviews';
import { createGuideHandlers, createInterviews, SUMMARY_QUEUE } from '@credalent/interviews/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs, readJobDomainAsSystem } from '@credalent/jobs/composition';
import type { WorkspaceContext, WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-003 against real PostgreSQL as the non-owner aivera_app role (ADR-004, ADR-005): the interview guide's worker
// job, wired as apps/backend/worker wires it (the assessment's guide drafter with the system reads, the real AI client
// over the fake provider, the consumer with its inbox), after a scheduled interview's InterviewScheduled.v1.
// Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const id = (n: number) => `0190d4a2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const AYESHA = id(0xb1);
const NOW = new Date('2026-11-15T08:00:00.000Z');
const CLAIM = 'raised answer accuracy from 71% to 88%';
const ARABIC = 'built a Gulf Arabic evaluation set';

const q = (text: string, sourceId: string, quote: string) => ({
  text,
  strongAnswer: 'Names the set and how answers were graded.',
  weakAnswer: 'Cannot say which questions the figure was measured on.',
  citations: [{ sourceId, quote }],
});
// Cost and reliability (25%) has no evidence, so its source is its rubric line (S1); Retrieval and evaluation (20%)
// rests on the CV claim (S2); the notes come last.
const guide = (retrieval: ReturnType<typeof q>[]) =>
  JSON.stringify({
    gaps: [
      {
        competencyId: 'C1',
        description: 'In this part you will walk us through cost and latency work you did.',
        questions: [
          q('Describe a time you cut cost per request: what did you change?', 'S1', 'Cost and reliability'),
          q('How did you measure latency before and after a change?', 'S1', 'Cost and reliability'),
        ],
        liveTask: null,
      },
      {
        competencyId: 'C2',
        description: 'In this part you will walk us through how you measured answer quality.',
        questions: retrieval,
        liveTask: {
          scenario: 'A support assistant answers 200 made-up questions. Design how you would grade them.',
          minutes: 15,
          aiPolicy: 'not_allowed',
          citations: [{ sourceId: 'S2', quote: retrieval[0]?.citations[0]?.quote ?? '' }],
        },
      },
    ],
  });
const fixtures = [
  {
    when: 'Cannot share: C2',
    completion: guide([
      q('Walk through the Gulf Arabic evaluation set', 'S2', 'Gulf Arabic evaluation set'),
      q('How were its questions written?', 'S2', ARABIC),
    ]),
  },
  {
    when: 'Write the interview guide',
    completion: guide([
      q('How was the 71% measured, on which questions, and who built that set?', 'S2', CLAIM),
      q('What did you change yourself to move accuracy from 71% to 88%?', 'S2', CLAIM),
    ]),
  },
];

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let audit: AuditContract;
let evidence: EvidenceContract;
let assessment: AssessmentContract;
let interviews: InterviewsContract;
let consumer: ReturnType<typeof createConsumer>;
let w1: string;
let w2: string;
let sae: string;
let rubric: NonNullable<Awaited<ReturnType<ReturnType<typeof createApprovedRubricReads>['approvedRubric']>>>;
let RETRIEVAL: string;
let COST: string;
let PYTHON: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId: AYESHA }, workspaceId, fn);
const competency = (name: string, weightPercent: number, levelNeeded: number): Competency => ({
  name,
  evidenceExpected: `Evidence of ${name.toLowerCase()}`,
  weightPercent,
  levelNeeded,
  type: 'mandatory',
  origin: 'from_description',
});

let next = 0x2000;
/** A synthetic candidate with checked Python work and one more item on Retrieval and evaluation, scheduled for Round 1. */
const candidate = async (retrieval: { excerpt: string; provenance: 'claim' | 'awaiting-defence' }, ids?: string[]) => {
  const n = next++;
  const { personId: candidateId, applicationId } = await as(w1, (ctx) =>
    intake.receiveApplication(ctx, {
      jobId: sae,
      person: {
        displayName: 'Daniel Novak',
        identifiers: [{ type: 'cv_hash', value: n.toString(16).padStart(64, '0') }],
        synthetic: true,
      },
      source: 'linkedin',
    }),
  );
  const record = (
    competencyId: string,
    level: number,
    item: { excerpt: string; provenance: 'corroborated' | 'claim' | 'awaiting-defence' },
  ) =>
    as(w1, (ctx) =>
      evidence.recordEvidence(ctx, {
        candidateId,
        source: {
          kind: item.provenance === 'corroborated' ? 'repository' : 'cv',
          label: item.provenance === 'corroborated' ? 'rag-service' : 'CV',
          url: item.provenance === 'corroborated' ? 'https://code.credalent.example/daniel/rag-service' : null,
          blobFileId: null,
          capturedAt: NOW,
          checkedAt: item.provenance === 'corroborated' ? NOW : null,
          checkMethod: item.provenance === 'corroborated' ? 'Commit history' : null,
        },
        items: [
          {
            excerpt: item.excerpt,
            excerptSpan: null,
            provenance: item.provenance,
            strength:
              item.provenance === 'corroborated' ? 'strong' : item.provenance === 'claim' ? 'supporting' : 'claim',
            limit: item.provenance === 'corroborated' ? 'Shows the code, not its use.' : 'Nothing to inspect yet.',
            competencies: [{ jobId: sae, competencyId, level }],
          },
        ],
        synthetic: true,
      }),
    );
  await record(PYTHON, 5, { excerpt: 'authored 301 of 340 commits', provenance: 'corroborated' });
  await record(RETRIEVAL, 4, retrieval);
  await as(w1, async (ctx) =>
    assessment.assessCandidate(ctx, {
      candidateId,
      jobId: sae,
      rubric: { versionId: rubric.id, competencies: rubric.competencies },
      evidence: await evidence.listEvidenceForCandidate(ctx, candidateId, sae),
    }),
  );
  const { interviewId } = await as(w1, (ctx) =>
    interviews.createInterview(ctx, {
      applicationId,
      round: 1,
      interviewerUserId: AYESHA,
      scheduledAt: new Date('2026-11-20T10:00:00.000Z'),
      competencyIds: ids ?? [RETRIEVAL, COST],
    }),
  );
  return { candidateId, interviewId };
};

/** The interview's InterviewScheduled.v1 as the relay sends it. */
const scheduled = async (interviewId: string): Promise<Envelope> => {
  const [row] = await admin.execute<{
    id: string;
    type: string;
    workspace_id: string;
    payload: unknown;
    occurred_at: Date;
  }>(
    sql`select id, type, workspace_id, payload, occurred_at from interviews.outbox where payload->>'interviewId' = ${interviewId}`,
  );
  if (!row) throw new Error('No InterviewScheduled.v1 in the outbox');
  return {
    id: row.id,
    type: row.type,
    workspaceId: row.workspace_id,
    payload: row.payload,
    occurredAt: new Date(row.occurred_at).toISOString(),
    correlationId: null,
  };
};

const deliver = async (envelope: Envelope) => {
  const settled: string[] = [];
  const delivery: Delivery = {
    body: envelope,
    deliveryCount: 1,
    complete: async () => void settled.push('complete'),
    abandon: async () => void settled.push('abandon'),
    deadLetter: async (reason) => void settled.push(`deadLetter: ${reason}`),
  };
  await consumer.handle(delivery);
  return settled;
};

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
  const applied = createCandidateJobResolver(jobs);
  intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit, () => NOW);
  evidence = createEvidence(workspaces, audit, () => NOW, applied);
  const { approvedRubric } = createApprovedRubricReads();
  assessment = createAssessment(workspaces, audit, jobs, () => NOW, applied);
  interviews = createInterviews(workspaces, jobs, approvedRubric, findApplication, () => NOW);
  consumer = createConsumer({
    db: app,
    queue: SUMMARY_QUEUE,
    // As apps/backend/worker wires it.
    handlers: createGuideHandlers({
      draftGuide: createGuideDrafter({
        ai: createAiClient({
          provider: fakeProvider({ fixtures }),
          budget: memoryTokenBudget(),
          sleep: async () => undefined,
        }),
        approvedRubric,
        evidence: readEvidenceForJobAsSystem,
        changes: readEvidenceChangesAsSystem,
        jobOf: readJobDomainAsSystem,
        identifiersOf: async (tx, workspaceId, candidateId) => {
          const person = await readPersonAsSystem(tx, workspaceId, candidateId);
          return person && { names: [person.displayName], emails: person.emails, phones: person.phones };
        },
      }),
      audit,
      now: () => NOW,
    }),
    now: () => NOW,
  });
  const workspace = (name: string) =>
    workspaces
      .createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId: AYESHA })
      .then((w) => w.id);
  w1 = await workspace('Demo hiring team');
  w2 = await workspace('Gulf Talent Partners');
  sae = await as(w1, (ctx) =>
    jobs.createJob(ctx, {
      title: 'Senior AI Engineer',
      jobType: 'ai_llm_engineering',
      hiringOwnerUserId: null,
      description: 'Senior AI Engineer, synthetic demo job.',
      synthetic: true,
    }),
  ).then((j) => j.id);
  const saved = await as(w1, (ctx) =>
    jobs.saveRubric(ctx, sae, {
      successStatement: 'Ships reliable AI features.',
      competencies: [
        competency('Python service engineering', 55, 4),
        competency('Retrieval and evaluation', 20, 3),
        competency('Cost and reliability', 25, 3),
      ],
    }),
  );
  const sent = await as(w1, (ctx) => jobs.submitRubric(ctx, saved.id));
  await as(w1, (ctx) => jobs.approveRubric(ctx, sent.id, sent.revision));
  const approved = await withWorkspace(app, w1, (tx) => approvedRubric(tx, w1, sae));
  if (!approved) throw new Error('The rubric was not approved');
  rubric = approved;
  const idOf = (name: string) => rubric.competencies.find((c) => c.name === name)?.id ?? '';
  [PYTHON, RETRIEVAL, COST] = [
    idOf('Python service engineering'),
    idOf('Retrieval and evaluation'),
    idOf('Cost and reliability'),
  ];
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Guide is generated for the scheduled interview', () => {
  it('stores the guide once for a duplicated message, audits it, and the list shows "Guide ready"', async () => {
    const { interviewId } = await candidate({ excerpt: CLAIM, provenance: 'claim' });
    const envelope = await scheduled(interviewId);
    expect(await deliver(envelope)).toEqual(['complete']);
    // The same message again (Service Bus redelivers at least once): nothing more is stored or audited.
    expect(await deliver(envelope)).toEqual(['complete']);
    const stored = await as(w1, (ctx) => interviews.getGuide(ctx, interviewId));
    expect(stored?.status).toBe('ready');
    expect(stored?.gaps.map((g) => g.competencyId)).toEqual([COST, RETRIEVAL]);
    const retrieval = stored?.gaps[1];
    expect(retrieval?.questions[0]?.text).toBe('How was the 71% measured, on which questions, and who built that set?');
    // Every question cites the evidence item or the rubric line it probes.
    expect(stored?.gaps.flatMap((g) => g.questions).every((x) => x.citations.length > 0)).toBe(true);
    expect(retrieval?.questions[0]?.citations[0]?.itemId).toMatch(/^[0-9a-f-]{36}$/);
    expect(stored?.gaps[0]?.questions[0]?.citations[0]?.itemId).toBeNull();
    expect(retrieval?.liveTask).toMatchObject({ minutes: 15, aiPolicy: 'not_allowed' });
    const entries = await audit.listFor(w1, { type: 'interview', id: interviewId });
    expect(entries.map((e) => [e.action, e.note])).toEqual([
      ['interview.guide_generated', 'Round 1 guide generated from 2 evidence gaps.'],
    ]);
    expect((await as(w1, (ctx) => interviews.guideStatuses(ctx))).get(interviewId)).toBe('ready');
  });

  it('Scenario: candidate with no gaps: the guide says so and no model is asked', async () => {
    const { interviewId } = await candidate({ excerpt: CLAIM, provenance: 'claim' }, [PYTHON]);
    expect(await deliver(await scheduled(interviewId))).toEqual(['complete']);
    expect(await as(w1, (ctx) => interviews.getGuide(ctx, interviewId))).toMatchObject({ status: 'no_gaps', gaps: [] });
    expect(await audit.listFor(w1, { type: 'interview', id: interviewId })).toEqual([]);
  });
});

describe('Scenario: An "I cannot share this" answer becomes a probe in the guide', () => {
  it('the probe is stored, cites the item to check in interview, reaches the profile, and the score stays 0', async () => {
    const { candidateId, interviewId } = await candidate({ excerpt: ARABIC, provenance: 'awaiting-defence' });
    const before = await as(w1, (ctx) => assessment.getLatestAssessment(ctx, candidateId, sae));
    expect(await deliver(await scheduled(interviewId))).toEqual(['complete']);
    const stored = await as(w1, (ctx) => interviews.getGuide(ctx, interviewId));
    const retrieval = stored?.gaps.find((g) => g.competencyId === RETRIEVAL);
    expect(retrieval?.probe).toBe('Walk through the Gulf Arabic evaluation set');
    expect(retrieval?.questions[0]?.citations[0]?.quote).toBe('Gulf Arabic evaluation set');
    expect(await as(w1, (ctx) => interviews.guideProbes(ctx, candidateId, sae))).toEqual([
      { competencyId: RETRIEVAL, text: 'Walk through the Gulf Arabic evaluation set' },
    ]);
    // "To check in interview" counts zero, and drafting the guide wrote no new assessment.
    const after = await as(w1, (ctx) => assessment.getLatestAssessment(ctx, candidateId, sae));
    expect(after?.id).toBe(before?.id);
    expect(after?.competencies.find((c) => c.competencyId === RETRIEVAL)?.proven.level).toBe(0);
  });
});

describe('Row-level security', () => {
  // SAFETY: mutation check: replaced the tenant condition of `guides_tenant_isolation` with `true` in migration 0011 ->
  // this test failed (W2 read W1's guide).
  it('interviews.guides: another workspace reads nothing, with no repository filter at all, and cannot write', async () => {
    const { interviewId } = await candidate({ excerpt: CLAIM, provenance: 'claim' });
    await deliver(await scheduled(interviewId));
    const count = (workspaceId: string) =>
      withWorkspace(app, workspaceId, async (tx) => {
        const [row] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from interviews.guides`);
        return row?.n ?? 0;
      });
    expect(await count(w1)).toBeGreaterThan(0);
    expect(await count(w2)).toBe(0);
    await expect(
      withWorkspace(app, w2, (tx) =>
        tx.execute(sql`insert into interviews.guides (interview_id, workspace_id, status, gaps, created_at)
          values (${interviewId}, ${w1}, 'no_gaps', '[]'::jsonb, now())`),
      ),
    ).rejects.toThrow();
  });
});
