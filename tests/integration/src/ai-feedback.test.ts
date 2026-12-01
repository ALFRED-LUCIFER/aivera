import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { EXPLAIN_RANKING_VERSION } from '@credalent/ai';
import { proposalSubjectId, questionSubjectId, type AssessmentContract } from '@credalent/assessment';
import { createAssessment } from '@credalent/assessment/composition';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createCandidates, displayNamesInWorkspace } from '@credalent/candidates/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { IntakeContract } from '@credalent/intake';
import { createApplicationReads, createCandidateJobResolver, createIntake } from '@credalent/intake/composition';
import type { JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

// Feature: Recruiter feedback on AI output (AIV-P1-126), against real PostgreSQL as the non-owner aivera_app role
// (ADR-004, ADR-005), wired as apps/web/src/server/assessment.ts wires it. Synthetic cast only.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

const id = (n: number) => `0190d4a2-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const LAYLA = id(0xf1); // creates Gulf Talent Partners: its admin
const NADIA = id(0xf2); // a recruiter there
const HASSAN = id(0xf3); // hiring owner granted Senior AI Engineer
const KARIM = id(0xf4); // hiring owner with no grant
const RAMI = id(0xf5); // Rami Panel, interviewer granted Senior AI Engineer
const OMAR = id(0xf6); // creates Sample Logistics LLC
const SUMMARY = id(0xf7);
const COMPETENCY = id(0xf8);
const NOW = new Date('2026-12-01T09:00:00.000Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
let intake: IntakeContract;
let assessment: AssessmentContract;
let w1: string;
let w2: string;
let sae: string;
let daniel: string;
let resultId: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const record = (userId: string, input: Parameters<AssessmentContract['recordAiFeedback']>[1]) =>
  as(userId, w1, (ctx) => assessment.recordAiFeedback(ctx, input));

const rows = () =>
  admin.execute<{
    id: string;
    subject_kind: string;
    subject_id: string;
    verdict: string;
    reason_code: string | null;
    actor_id: string;
    template_version: string | null;
    deployment: string | null;
    job_id: string;
  }>(sql`select * from assessment.ai_feedback order by created_at, id`);

const audited = (feedbackId: string) => audit.listFor(w1, { type: 'ai_feedback', id: feedbackId });
const feedbackAudits = async () =>
  (
    await admin.execute<{ n: number }>(
      sql`select count(*)::int as n from audit.entry where action = 'ai_feedback.recorded'`,
    )
  )[0]?.n;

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
  intake = createIntake(workspaces, createCandidates(workspaces), jobs, displayNamesInWorkspace, audit, () => NOW);
  assessment = createAssessment(
    workspaces,
    audit,
    jobs,
    () => NOW,
    createCandidateJobResolver(jobs),
    createApplicationReads().candidatesForJob,
    undefined,
    undefined,
    undefined,
    undefined,
    // The interviews module's read, replaced: one proposal of one summary on Daniel's job.
    async (_ctx, summaryId, competencyId) =>
      summaryId === SUMMARY && competencyId === COMPETENCY
        ? { candidateId: daniel, jobId: sae, promptVersion: 'interviews.mapSummary@2' }
        : null,
  );

  const workspace = (name: string, creatorUserId: string) =>
    workspaces
      .createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })
      .then((w) => w.id);
  w1 = await workspace('Gulf Talent Partners', LAYLA);
  w2 = await workspace('Sample Logistics LLC', OMAR);
  sae = await as(LAYLA, w1, (ctx) =>
    jobs.createJob(ctx, {
      title: 'Senior AI Engineer',
      jobType: 'ai_llm_engineering',
      hiringOwnerUserId: null,
      description: 'Senior AI Engineer, synthetic demo job.',
      synthetic: true,
    }),
  ).then((j) => j.id);
  const rubric = await as(LAYLA, w1, async (ctx) => {
    const saved = await jobs.saveRubric(ctx, sae, {
      successStatement: 'Ships reliable LLM systems.',
      competencies: [
        {
          name: 'LLM systems in production',
          evidenceExpected: 'A repository or a document',
          weightPercent: 100,
          levelNeeded: 4,
          type: 'mandatory',
          origin: 'from_description',
        },
      ],
    });
    await jobs.submitRubric(ctx, saved.id);
    await jobs.approveRubric(ctx, saved.id);
    return saved;
  });
  daniel = (
    await as(LAYLA, w1, (ctx) =>
      intake.receiveApplication(ctx, {
        jobId: sae,
        person: {
          displayName: 'Daniel Novak',
          identifiers: [{ type: 'email', value: 'daniel.novak@example.com' }],
          synthetic: true,
        },
        source: 'linkedin',
      }),
    )
  ).personId;
  const competencyId = id(0xfa);
  resultId = (
    await as(LAYLA, w1, (ctx) =>
      assessment.assessCandidate(ctx, {
        candidateId: daniel,
        jobId: sae,
        rubric: {
          versionId: rubric.id,
          competencies: [{ id: competencyId, weightPercent: 100, levelNeeded: 4, type: 'mandatory' }],
        },
        evidence: [],
      }),
    )
  ).id;
  // His cached AI explanation and suggested questions, as explainRanking and suggestInterviewQuestions store them.
  const gaps = [
    {
      competencyId,
      questions: [
        {
          text: 'How was the 71% measured, on which questions, and who built that set?',
          strongAnswer: 'Names the set and its owner.',
          weakAnswer: 'Repeats the figure.',
          citations: [{ itemId: null, quote: 'Designs evaluation sets.' }],
        },
      ],
    },
  ];
  await withWorkspace(app, w1, async (tx) => {
    await tx.execute(sql`insert into assessment.explanation (result_id, prompt_version, workspace_id, statements, created_at)
      values (${resultId}, ${EXPLAIN_RANKING_VERSION}, ${w1}, '[]'::jsonb, ${NOW.toISOString()})`);
    await tx.execute(sql`insert into assessment.suggested_questions (result_id, workspace_id, prompt_version, gaps, created_at)
      values (${resultId}, ${w1}, 'assessment.suggestQuestions@2', ${JSON.stringify(gaps)}::jsonb, ${NOW.toISOString()})`);
    await tx.execute(sql`insert into workspaces.member (workspace_id, user_id, role, status) values
      (${w1}, ${NADIA}, 'recruiter', 'active'), (${w1}, ${HASSAN}, 'hiring_owner', 'active'),
      (${w1}, ${KARIM}, 'hiring_owner', 'active'), (${w1}, ${RAMI}, 'interviewer', 'active')`);
  });
  for (const userId of [HASSAN, RAMI])
    await as(LAYLA, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId, jobId: sae }));
  questionId = questionSubjectId(resultId, competencyId, 0);
});

let questionId: string;

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

describe('Scenario: Mark a suggested question as not helpful', () => {
  it('stores one row with the kind, verdict, reason, prompt version and member, and audits it with the question id', async () => {
    const { feedbackId } = await record(NADIA, {
      subjectKind: 'suggested_question',
      subjectId: questionId,
      verdict: 'not_helpful',
      reasonCode: 'not_relevant_to_job',
    });
    const [row] = (await rows()).filter((r) => r.id === feedbackId);
    expect(row).toMatchObject({
      subject_kind: 'suggested_question',
      subject_id: questionId,
      verdict: 'not_helpful',
      reason_code: 'not_relevant_to_job',
      actor_id: NADIA,
      template_version: 'assessment.suggestQuestions@2',
      deployment: 'gpt-main',
      job_id: sae,
    });
    const [entry] = await audited(feedbackId);
    expect(entry).toMatchObject({
      action: 'ai_feedback.recorded',
      actor: { type: 'user', id: NADIA },
      occurredAt: NOW,
      after: { subjectKind: 'suggested_question', subjectId: questionId, verdict: 'not_helpful' },
    });
  });

  it('a question the snapshot does not have is refused, recording nothing', async () => {
    const before = (await rows()).length;
    await expect(
      record(NADIA, {
        subjectKind: 'suggested_question',
        subjectId: `${questionId.slice(0, -1)}2`,
        verdict: 'helpful',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await rows()).toHaveLength(before);
  });
});

describe('Scenario: Correct an explanation, and nothing else changes', () => {
  it('records "corrected" with the prompt version, and his score, range, rank and history stay as they were', async () => {
    const read = () =>
      as(LAYLA, w1, async (ctx) => ({
        latest: await assessment.getLatestAssessment(ctx, daniel, sae),
        ranking: await assessment.listRanking(ctx, sae),
        history: await assessment.scoreHistory(ctx, daniel, sae),
      }));
    const before = await read();
    const { feedbackId } = await record(LAYLA, {
      subjectKind: 'explanation',
      subjectId: resultId,
      verdict: 'corrected',
      reasonCode: 'claim_treated_as_evidence',
    });
    expect((await rows()).find((r) => r.id === feedbackId)).toMatchObject({
      verdict: 'corrected',
      template_version: EXPLAIN_RANKING_VERSION,
    });
    expect(await read()).toEqual(before);
  });
});

describe('Scenario: A reason is required for not helpful and corrected', () => {
  it('"corrected" with no reason code is refused before anything is read, and nothing is recorded or audited', async () => {
    const [count, audits] = [(await rows()).length, await feedbackAudits()];
    await expect(
      record(LAYLA, { subjectKind: 'explanation', subjectId: resultId, verdict: 'corrected' }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(await rows()).toHaveLength(count);
    expect(await feedbackAudits()).toBe(audits);
  });

  it('the database refuses a "not helpful" row with no reason too', async () => {
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(sql`insert into assessment.ai_feedback (id, workspace_id, job_id, subject_kind, subject_id, verdict,
          actor_id, created_at, updated_at) values (${id(0xfe)}, ${w1}, ${sae}, 'ranking', ${resultId}, 'not_helpful',
          ${LAYLA}, now(), now())`),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: '23514' }));
  });
});

describe('Scenario: Changing my mind keeps one row and audits both', () => {
  it('a second verdict on his rank line replaces the first, and both are audited', async () => {
    const first = await record(HASSAN, { subjectKind: 'ranking', subjectId: resultId, verdict: 'helpful' });
    const second = await record(HASSAN, {
      subjectKind: 'ranking',
      subjectId: resultId,
      verdict: 'not_helpful',
      reasonCode: 'evidence_undervalued',
    });
    expect(second.feedbackId).toBe(first.feedbackId);
    const mine = (await rows()).filter((r) => r.actor_id === HASSAN && r.subject_kind === 'ranking');
    expect(mine).toEqual([
      expect.objectContaining({ verdict: 'not_helpful', template_version: null, deployment: null }),
    ]);
    expect((await audited(first.feedbackId)).map((e) => e.after?.['verdict'])).toEqual(['helpful', 'not_helpful']);
  });
});

describe('Scenario: Only people on the job can record feedback', () => {
  // SAFETY: mutation check: authorised 'candidate.view' in place of 'ai_feedback.record' -> this test failed
  it('Rami Panel, an interviewer on the job, is refused: nothing is recorded or audited', async () => {
    const [count, audits] = [(await rows()).length, await feedbackAudits()];
    await expect(
      record(RAMI, { subjectKind: 'explanation', subjectId: resultId, verdict: 'helpful' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await rows()).toHaveLength(count);
    expect(await feedbackAudits()).toBe(audits);
  });

  // SAFETY: mutation check: dropped the grant check (`grants.covers`) in workspaces authorize and passed the subject's
  // job as the resource in place of `candidateJob`'s (which row-level security also hides) -> this test failed
  it('a hiring owner without the job grant is refused; one granted the job records', async () => {
    const [count, audits] = [(await rows()).length, await feedbackAudits()];
    await expect(
      record(KARIM, { subjectKind: 'explanation', subjectId: resultId, verdict: 'helpful' }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect(await rows()).toHaveLength(count);
    expect(await feedbackAudits()).toBe(audits);
    await expect(
      record(HASSAN, { subjectKind: 'explanation', subjectId: resultId, verdict: 'helpful' }),
    ).resolves.toEqual({ feedbackId: expect.any(String) });
  });

  it('a proposed change is recorded against its summary proposal, and an unknown one is refused', async () => {
    const { feedbackId } = await record(NADIA, {
      subjectKind: 'proposed_change',
      subjectId: proposalSubjectId(SUMMARY, COMPETENCY),
      verdict: 'corrected',
      reasonCode: 'wrong_competency',
    });
    expect((await rows()).find((r) => r.id === feedbackId)).toMatchObject({
      template_version: 'interviews.mapSummary@2',
      deployment: 'gpt-main',
      job_id: sae,
    });
    await expect(
      record(NADIA, {
        subjectKind: 'proposed_change',
        subjectId: proposalSubjectId(SUMMARY, id(0xfd)),
        verdict: 'helpful',
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('Scenario: Another workspace cannot see or write feedback', () => {
  it("Sample Logistics LLC cannot record on Gulf Talent Partners' snapshot", async () => {
    await expect(
      as(OMAR, w2, (ctx) =>
        assessment.recordAiFeedback(ctx, { subjectKind: 'ranking', subjectId: resultId, verdict: 'helpful' }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  // SAFETY: mutation check: ALTER TABLE assessment.ai_feedback DISABLE ROW LEVEL SECURITY before the read -> this test
  // failed. Removing FORCE alone fails the forced-RLS listing in assessment.test.ts (aivera_app owns no table).
  it('reading assessment.ai_feedback with the repository filter removed returns no row', async () => {
    const leaked = await withWorkspace(app, w2, (tx) => tx.execute(sql`select id from assessment.ai_feedback`));
    expect(leaked).toHaveLength(0);
    const own = await withWorkspace(app, w1, (tx) => tx.execute(sql`select id from assessment.ai_feedback`));
    expect(own.length).toBeGreaterThan(0);
  });
});
