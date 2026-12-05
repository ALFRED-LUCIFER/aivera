import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAiClient, fakeProvider, memoryTokenBudget, type AiService } from '@credalent/ai';
import type { AssistantContract } from '@credalent/assistant';
import { createAssistant, type AssistantDeps } from '@credalent/assistant/composition';
import { createAudit } from '@credalent/audit/composition';
import type { CandidatesContract } from '@credalent/candidates';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { IntakeContract } from '@credalent/intake';
import { createIntake, findApplication } from '@credalent/intake/composition';
import type { InterviewsContract } from '@credalent/interviews';
import { createInterviews } from '@credalent/interviews/composition';
import type { Competency, JobsContract } from '@credalent/jobs';
import { createApprovedRubricReads, createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-028 and AIV-P2-030 against real PostgreSQL, as the non-owner aivera_app role (ADR-004, ADR-005): the assistant
// with the real workspaces, jobs, candidates, intake, interviews and audit modules. The model is the fake AI service,
// answering what each test sets. Ranking and evidence reads are fixed ports (their own suites test their row-level
// security). Synthetic cast only (docs/00-product/personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const AYESHA = '0190d4a2-0000-7000-8000-0000000a1e5a'; // admin of both workspaces
const ZAID = '0190d4a2-0000-7000-8000-00000000a1d0'; // recruiter
const RANA = '0190d4a2-0000-7000-8000-00000000ba1a'; // a second recruiter
const LINA = '0190d4a2-0000-7000-8000-0000000011aa'; // interviewer granted Senior AI Engineer
const NOW = new Date('2026-12-03T05:00:00.000Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let candidates: CandidatesContract;
let intake: IntakeContract;
let interviews: InterviewsContract;
let w1: string;
let w2: string;
let job: string;
let w2Job: string;
let sara: string;
let w2Sara: string;
let round1: string;
let clock = NOW;
/** What the fake model answers next, and every request it was sent. */
let reply = '';
const sent: string[] = [];

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);
const competency = (name: string): Competency => ({
  name,
  evidenceExpected: 'A repository, a document or a reference',
  weightPercent: 50,
  levelNeeded: 3,
  type: 'mandatory',
  origin: 'from_description',
});
const answer = (o: { statements?: unknown[]; refusal?: string | null; action?: unknown }) =>
  JSON.stringify({ statements: o.statements ?? [], refusal: o.refusal ?? null, action: o.action ?? null });

const unused = async () => {
  throw new Error('not in this suite');
};

const service: AiService = async (_task, request) => {
  sent.push(request.prompt);
  return { output: reply, usage: { inputTokens: 900, outputTokens: 100 } };
};

/** The assistant over the app role; `people` may be replaced to show what reading outside the scoped transaction does. */
const assistantWith = (people?: AssistantDeps['candidates']['listPeople']): AssistantContract =>
  createAssistant({
    workspaces,
    jobs,
    approvedRubric: createApprovedRubricReads(),
    assessment: {
      // Both Saras, as a buggy ranking would return them: only the people tool decides who reaches the model.
      listRanking: async () => ({
        status: 'ranked',
        rubricVersionId: crypto.randomUUID(),
        rows: [sara, w2Sara].map((candidateId, i) => ({
          candidateId,
          rank: i + 1,
          backedScore: 72,
          upperBound: 85,
          verifiedScore: null,
          skills: [],
          meetsNeed: 1,
          competencyCount: 2,
          confidence: 'High' as const,
          missingCritical: [],
          gaps: [],
          cited: null,
          band: null,
          assessedAt: NOW,
        })),
      }),
      getLatestAssessment: async () => null,
      interviewGaps: async () => ['g1', 'g2'],
    },
    evidence: {
      listEvidenceForCandidate: async () => [],
      getEvidenceItem: async () => null,
      getOpenRequest: async () => null,
      createDraftRequest: async () => {
        throw new Error('not in this suite');
      },
    },
    candidates: { getPerson: candidates.getPerson, listPeople: people ?? candidates.listPeople },
    intake,
    interviews,
    decisions: { getPack: async () => null },
    audit: createAudit(app, () => clock),
    ai: createAiClient({ provider: fakeProvider(), budget: memoryTokenBudget(), service, sleep: async () => {} }),
    memberName: async (userId) => (userId === ZAID ? 'Zaid Recruiter' : null),
    now: () => clock,
  });
let assistant: AssistantContract;

const count = async (table: string) =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from ${sql.raw(table)}`))[0]?.n);
/** Rows in every table outside the assistant schema, so a propose that wrote anywhere else is seen. */
const otherRows = async () => {
  const tables = await admin.execute<{ t: string }>(sql`select format('%I.%I', table_schema, table_name) as t
    from information_schema.tables where table_type = 'BASE TABLE'
      and table_schema not in ('assistant', 'pg_catalog', 'information_schema', 'migrations')`);
  const counts: Record<string, number> = {};
  for (const { t } of tables) counts[t] = await count(t);
  return counts;
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 1 });
  const audit = createAudit(app, () => NOW);
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  candidates = createCandidates(workspaces, () => NOW);
  interviews = createInterviews(
    workspaces,
    jobs,
    createApprovedRubricReads().approvedRubric,
    findApplication,
    () => NOW,
    {
      latestAssessment: unused,
      previewScoreChange: unused,
      applyScoreChange: unused,
      recordSummaryEvidence: unused,
      // The candidate's evidence gaps a round with no competencies of its own tests (AIV-P2-095): two of the rubric's.
      interviewGaps: async (ctx, _candidateId, jobId) =>
        (await createApprovedRubricReads().approvedRubric(ctx.tx, ctx.workspaceId, jobId))?.competencies.map(
          (c) => c.id,
        ) ?? [],
    },
  );
  intake = createIntake(workspaces, candidates, jobs, displayNamesInWorkspace, audit, () => NOW, {
    createInterview: interviews.createInterview,
  });
  const newWorkspace = async (name: string) =>
    (
      await workspaces.createWorkspace({
        name,
        company: name,
        hiringFocus: 'AI',
        synthetic: true,
        creatorUserId: AYESHA,
      })
    ).id;
  w1 = await newWorkspace('Demo Hiring Co');
  w2 = await newWorkspace('Gulf Talent Partners');
  await withWorkspace(app, w1, (tx) =>
    tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status) values
      (${w1}, ${ZAID}, 'recruiter', 'active'), (${w1}, ${RANA}, 'recruiter', 'active'),
      (${w1}, ${LINA}, 'interviewer', 'active')`),
  );
  const newJob = async (workspaceId: string) => {
    const created = await as(AYESHA, workspaceId, (ctx) =>
      jobs.createJob(ctx, {
        title: 'Senior AI Engineer',
        jobType: 'ai_llm_engineering',
        description: 'Senior AI Engineer, synthetic.',
        synthetic: true,
      }),
    );
    const saved = await as(AYESHA, workspaceId, (ctx) =>
      jobs.saveRubric(ctx, created.id, {
        successStatement: 'Ships reliable AI features.',
        competencies: [competency('Retrieval and evaluation'), competency('LLM systems in production')],
      }),
    );
    const submitted = await as(AYESHA, workspaceId, (ctx) => jobs.submitRubric(ctx, saved.id));
    await as(AYESHA, workspaceId, (ctx) => jobs.approveRubric(ctx, submitted.id, submitted.revision));
    return created.id;
  };
  job = await newJob(w1);
  w2Job = await newJob(w2);
  await as(AYESHA, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, jobId: job }));
  const apply = (workspaceId: string, jobId: string, email: string) =>
    as(AYESHA, workspaceId, (ctx) =>
      intake.receiveApplication(ctx, {
        jobId,
        person: {
          displayName: 'Sara Al Qahtani',
          identifiers: [{ type: 'email', value: email }],
          synthetic: true,
        },
        source: 'careers_page',
      }),
    );
  const applied = await apply(w1, job, 'sara.al.qahtani@example.com');
  sara = applied.personId;
  w2Sara = (await apply(w2, w2Job, 'sara.qahtani.w2@example.com')).personId;
  // Round 1 held: chosen for interview, then completed (the scorecard path is the interviews suite's).
  await as(ZAID, w1, (ctx) =>
    intake.chooseForInterview(ctx, { jobId: job, applicationIds: [applied.applicationId], reason: 'First shortlist' }),
  );
  round1 =
    (await admin.execute<{ id: string }>(sql`select id from interviews.interview where candidate_id = ${sara}`))[0]
      ?.id ?? '';
  await admin.execute(sql`update interviews.interview set status = 'completed' where id = ${round1}`);
  assistant = assistantWith();
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

const ask = (userId: string, question: string, context: object) =>
  as(userId, w1, (ctx) => assistant.ask(ctx, { context, question }));

describe('Scenario: Context outside my workspace is refused', () => {
  it('a W2 job or person id gets 403, and nothing is sent to the model', async () => {
    sent.length = 0;
    await expect(ask(ZAID, 'Why?', { page: 'candidates', jobId: w2Job })).rejects.toThrow(ForbiddenError);
    await expect(ask(ZAID, 'Why?', { page: 'candidate', candidateId: w2Sara, jobId: job })).rejects.toThrow(
      ForbiddenError,
    );
    expect(sent).toEqual([]);
  });
});

describe('Scenario: No cross-workspace data', () => {
  // SAFETY: mutation check: wired this test's people tool to the owner connection (the next test's `unscoped`) -> this test failed (W2's Sara reached the model as C2)
  it("asking about Sara Al Qahtani reads only the demo workspace's Sara", async () => {
    sent.length = 0;
    reply = answer({});
    await ask(ZAID, 'Tell me about Sara Al Qahtani', { page: 'candidates', jobId: job });
    expect(sent[0]).toContain('Tell me about C1');
    expect(sent[0]).toContain('C1: ranked 1 of 2');
    expect(sent[0]).not.toContain('C2');
  });

  it('the same read outside the scoped transaction would leak, which is why the tools take the member context', async () => {
    sent.length = 0;
    const unscoped = assistantWith(async () =>
      (
        await admin.execute<{ id: string; display_name: string }>(sql`select id, display_name from candidates.person`)
      ).map((p) => ({ ...p, displayName: p.display_name, emails: [], phones: [] }) as never),
    );
    await as(ZAID, w1, (ctx) => unscoped.ask(ctx, { context: { page: 'candidates', jobId: job }, question: 'Who?' }));
    expect(sent[0]).toContain('C2: ranked 2 of 2');
  });
});

const propose = async (userId = ZAID) => {
  reply = answer({ action: { type: 'move_stage', candidates: ['C1'] } });
  const result = await ask(userId, 'Move Sara to Round 2', { page: 'candidate', candidateId: sara, jobId: job });
  if (result.status !== 'answered' || !result.previews[0]) throw new Error(`no preview: ${JSON.stringify(result)}`);
  return result.previews[0];
};
const roundsOf = () =>
  admin.execute<{ round: number; status: string }>(
    sql`select round, status from interviews.interview where candidate_id = ${sara} order by round`,
  );
const confirmations = () =>
  admin.execute<{ actor: string; note: string; after: Record<string, string> }>(
    sql`select actor_id as actor, note, after from audit.entry where action = 'assistant.confirmed' order by seq`,
  );

describe('Scenario: A proposed stage move is only a preview, then confirmed', () => {
  // SAFETY: mutation check: applied the move in `store` (on propose) -> this test failed (a Round 2 interview existed)
  it('propose writes only the proposal and the turn: nothing in any other schema', async () => {
    const before = await otherRows();
    const preview = await propose();
    expect(preview).toMatchObject({
      type: 'move_stage',
      candidateName: 'Sara Al Qahtani',
      fromRound: 1,
      toRound: 2,
      questions: 2,
    });
    expect(await otherRows()).toEqual(before);
    expect(await roundsOf()).toEqual([{ round: 1, status: 'completed' }]);
  });

  it('an interviewer confirming gets 403 and nothing changes', async () => {
    const preview = await propose();
    await expect(as(LINA, w1, (ctx) => assistant.confirmAction(ctx, preview.proposalId))).rejects.toThrow(
      ForbiddenError,
    );
    expect(await roundsOf()).toEqual([{ round: 1, status: 'completed' }]);
  });

  it('confirm writes exactly one change and one confirmation entry: proposed by Credalent, confirmed by me', async () => {
    const preview = await propose();
    const entriesBefore = await count('audit.entry');
    const outboxBefore = await count('interviews.outbox');
    expect(await as(ZAID, w1, (ctx) => assistant.confirmAction(ctx, preview.proposalId))).toEqual({
      status: 'applied',
    });
    expect(await roundsOf()).toEqual([
      { round: 1, status: 'completed' },
      { round: 2, status: 'to_schedule' },
    ]);
    expect(await confirmations()).toEqual([
      {
        actor: ZAID,
        note: 'Proposed by Credalent, confirmed by Zaid Recruiter',
        after: { proposalId: preview.proposalId, jobId: job, type: 'move_stage' },
      },
    ]);
    // Exactly one change (the planned round) and one audit entry, the confirmation: planning a round audits nothing else.
    expect((await count('audit.entry')) - entriesBefore).toBe(1);
    // No message to Sara: nothing in any notification or the interviews outbox.
    expect(await count('notifications.message')).toBe(0);
    expect((await count('interviews.outbox')) - outboxBefore).toBe(0);
    // Single use.
    await expect(as(ZAID, w1, (ctx) => assistant.confirmAction(ctx, preview.proposalId))).rejects.toThrow(
      'This preview is not available.',
    );
  });

  it('a stale proposal is refused: another recruiter planned the round after the preview', async () => {
    await admin.execute(sql`delete from interviews.interview where candidate_id = ${sara} and round = 2`);
    const preview = await propose();
    const other = await propose(RANA);
    await as(RANA, w1, (ctx) => assistant.confirmAction(ctx, other.proposalId));
    expect(await as(ZAID, w1, (ctx) => assistant.confirmAction(ctx, preview.proposalId))).toEqual({
      status: 'stale',
      preview: null,
      skipped: { candidateName: 'Sara Al Qahtani', reason: 'next_round_planned' },
    });
    expect((await roundsOf()).map((r) => r.round)).toEqual([1, 2]);
  });
});

describe('Conversations are kept 90 days', () => {
  it("a turn older than 90 days is gone after the workspace's next question; another workspace's stays", async () => {
    reply = answer({});
    clock = new Date(NOW.getTime() - 91 * 24 * 60 * 60 * 1000);
    await ask(ZAID, 'An old question?', { page: 'desk' });
    await as(AYESHA, w2, (ctx) => assistant.ask(ctx, { context: { page: 'desk' }, question: 'A W2 question?' }));
    clock = NOW;
    await ask(ZAID, 'A new question?', { page: 'desk' });
    const questions = await admin.execute<{ question: string }>(sql`select question from assistant.turn`);
    expect(questions.map((q) => q.question)).toContain('A W2 question?');
    expect(questions.map((q) => q.question)).not.toContain('An old question?');
    expect(questions.map((q) => q.question)).toContain('A new question?');
  });
});
