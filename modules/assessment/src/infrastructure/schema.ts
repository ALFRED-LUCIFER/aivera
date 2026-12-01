import { inboxTable } from '@credalent/db/outbox';
import { tenantPolicy } from '@credalent/db/tenant-policy';
import { STRENGTHS } from '@credalent/evidence';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { CompetencyResult } from '../domain/assess.ts';
import type { RestsOn } from '../application/firstPass.ts';
import type { ExplanationStatement } from '../domain/explain.ts';
import { NEXT_STEPS, type MustHave } from '../domain/firstPass.ts';
import { REASON_CODES, SUBJECT_KINDS, VERDICTS } from '../domain/feedback.ts';
import { OUTCOMES } from '../domain/outcome.ts';
import type { SuggestedGap } from '../domain/questions.ts';
import { RATINGS } from '../domain/scoreChange.ts';

export const assessment = pgSchema('assessment');

// One row per assessment that changed something: the score history of a candidate for a job. Append-only (0001).
// Ids, levels and numbers only, so a row holds no candidate personal data.
export const result = assessment
  .table(
    'result',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      // Opaque ids of the candidates and jobs modules: no foreign key across modules (AGENTS.md 3.3).
      candidateId: uuid('candidate_id').notNull(),
      jobId: uuid('job_id').notNull(),
      rubricVersionId: uuid('rubric_version_id').notNull(),
      backedScore: smallint('backed_score').notNull(),
      upperBound: smallint('upper_bound').notNull(),
      meetsNeed: smallint('meets_need').notNull(),
      competencyCount: smallint('competency_count').notNull(),
      missingCritical: jsonb('missing_critical').$type<string[]>().notNull(),
      confidence: text({ enum: ['High', 'Medium', 'Low'] }).notNull(),
      competencies: jsonb().$type<CompetencyResult[]>().notNull(),
      assessedAt: timestamp('assessed_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      index('result_candidate_job_idx').on(t.workspaceId, t.candidateId, t.jobId, t.assessedAt),
      // The ranking reads a job's results (AIV-P1-031).
      index('result_job_idx').on(t.workspaceId, t.jobId, t.assessedAt),
      // The domain's guarantees again, so no write path can store a backed score above its range.
      check(
        'result_scores_check',
        sql`${t.backedScore} between 0 and 100 and ${t.upperBound} between ${t.backedScore} and 100`,
      ),
      check('result_meets_need_check', sql`${t.meetsNeed} between 0 and ${t.competencyCount}`),
      check('result_confidence_check', sql`${t.confidence} in ('High', 'Medium', 'Low')`),
      tenantPolicy('result_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The AI explanation of a stored result (AIV-P1-033), cached per result id and prompt version: a new result or a new
// prompt writes a new row. Holds the statements with their quotes of the candidate's evidence, so it stays in the database
// (AGENTS.md 1.2); deleting a result deletes its explanations (erasure, AIV-P3-014). Only AI answers are stored; the template is cheap and never cached.
export const explanation = assessment
  .table(
    'explanation',
    {
      resultId: uuid('result_id')
        .notNull()
        .references(() => result.id, { onDelete: 'cascade' }),
      promptVersion: text('prompt_version').notNull(),
      workspaceId: uuid('workspace_id').notNull(),
      statements: jsonb().$type<ExplanationStatement[]>().notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.resultId, t.promptVersion] }),
      tenantPolicy('explanation_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The suggested interview questions of a stored result (AIV-P1-113), one set per result: a new result gets a new set
// on demand. Holds the questions with their quotes of the candidate's evidence, so it stays in the database (AGENTS.md
// 1.2); deleting a result deletes its questions (erasure, AIV-P3-014). Guidance for a person: nothing scores from it.
export const suggestedQuestions = assessment
  .table(
    'suggested_questions',
    {
      resultId: uuid('result_id')
        .primaryKey()
        .references(() => result.id, { onDelete: 'cascade' }),
      workspaceId: uuid('workspace_id').notNull(),
      promptVersion: text('prompt_version').notNull(),
      gaps: jsonb().$type<SuggestedGap[]>().notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [tenantPolicy('suggested_questions_tenant_isolation', t.workspaceId)],
  )
  .enableRLS();

// The first pass of a stored result (AIV-P1-020), one per result, written by the worker: the must-haves it shows and
// what each rests on, the suggested next step and the "What it rests on" line with its quotes of the candidate's
// evidence, so it stays in the database (AGENTS.md 1.2); deleting a result deletes it (erasure, AIV-P3-014). Advice for a
// person: nothing scores, ranks or moves a stage from it.
export const firstPass = assessment
  .table(
    'first_pass',
    {
      resultId: uuid('result_id')
        .primaryKey()
        .references(() => result.id, { onDelete: 'cascade' }),
      workspaceId: uuid('workspace_id').notNull(),
      backed: smallint().notNull(),
      mustHaves: jsonb('must_haves').$type<MustHave[]>().notNull(),
      nextStep: text('next_step', { enum: NEXT_STEPS }).notNull(),
      restsOn: jsonb('rests_on').$type<RestsOn>(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      check('first_pass_backed_check', sql`${t.backed} between 0 and 3`),
      check(
        'first_pass_next_step_check',
        sql`${t.nextStep} in ('assess_fully', 'request_evidence', 'request_work_sample', 'check_before_acting')`,
      ),
      tenantPolicy('first_pass_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A person's applied interview-based change to one competency (AIV-P1-117): every later assessment re-applies it, so
// the interviewer's word stands until another interview changes it. Append-only (0008_force_rls_interview_change). `reason` is the person's own
// words about a candidate, so it stays here and in the audit note (AGENTS.md 1.2); a result's erasure deletes its changes.
export const interviewChange = assessment
  .table(
    'interview_change',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      jobId: uuid('job_id').notNull(),
      // The snapshot stored with the change.
      resultId: uuid('result_id')
        .notNull()
        .references(() => result.id, { onDelete: 'cascade' }),
      competencyId: uuid('competency_id').notNull(),
      // The interviews module's opaque interview id: the source the change cites.
      sourceId: uuid('source_id').notNull(),
      // The interviewer's rating as given; what it does to the score is the domain's mapping (scoreChange.ts).
      rating: text({ enum: RATINGS }).notNull(),
      level: smallint().notNull(),
      // The evidence items a `claim` change weakens.
      itemIds: jsonb('item_ids').$type<string[]>().notNull(),
      reason: text().notNull(),
      appliedBy: uuid('applied_by').notNull(),
      appliedAt: timestamp('applied_at', { withTimezone: true }).notNull(),
      idempotencyKey: uuid('idempotency_key').notNull(),
      // The preview the person confirmed: a retry under the same key must carry the same one.
      previewId: text('preview_id').notNull(),
    },
    (t) => [
      index('interview_change_candidate_job_idx').on(t.workspaceId, t.candidateId, t.jobId, t.appliedAt),
      // One apply per idempotency key: a retry can never store a second set of changes.
      uniqueIndex('interview_change_idempotency_idx').on(t.workspaceId, t.idempotencyKey, t.competencyId),
      check(
        'interview_change_rating_check',
        sql`${t.rating} in ('not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown')`,
      ),
      check('interview_change_level_check', sql`${t.level} between 0 and 5`),
      check('interview_change_reason_check', sql`length(trim(${t.reason})) > 0`),
      tenantPolicy('interview_change_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A person's verdict on one AI output (AIV-P1-126), one row per person and subject: a second verdict replaces the first,
// and each is audited. Reason codes only, no free text, so no candidate words enter. Nothing that scores or ranks reads
// it (architecture rule `feedback-not-ranking`). `subject_id` is text: a suggested question's id is composite (domain/feedback.ts).
export const aiFeedback = assessment
  .table(
    'ai_feedback',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      jobId: uuid('job_id').notNull(),
      subjectKind: text('subject_kind', { enum: SUBJECT_KINDS }).notNull(),
      subjectId: text('subject_id').notNull(),
      // The prompt and the deployment behind the subject; null for the rank line, which no model writes.
      templateVersion: text('template_version'),
      deployment: text(),
      verdict: text({ enum: VERDICTS }).notNull(),
      reasonCode: text('reason_code', { enum: REASON_CODES }),
      actorId: uuid('actor_id').notNull(),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      uniqueIndex('ai_feedback_subject_actor_idx').on(t.workspaceId, t.subjectKind, t.subjectId, t.actorId),
      check(
        'ai_feedback_subject_kind_check',
        sql`${t.subjectKind} in ('ranking', 'explanation', 'suggested_question', 'proposed_change')`,
      ),
      check('ai_feedback_verdict_check', sql`${t.verdict} in ('helpful', 'not_helpful', 'corrected')`),
      // A reason with "not helpful" and "corrected", none with "helpful".
      check('ai_feedback_reason_check', sql`(${t.verdict} = 'helpful') = (${t.reasonCode} is null)`),
      check(
        'ai_feedback_reason_code_check',
        sql`${t.reasonCode} in ('wrong_evidence_cited', 'missed_evidence', 'claim_treated_as_evidence', 'evidence_undervalued', 'wrong_competency', 'not_relevant_to_job', 'unclear', 'factually_wrong', 'other')`,
      ),
      tenantPolicy('ai_feedback_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A submitted scorecard's rating of a competency against the snapshot in force before it (AIV-P1-127): written with
// the scorecard's applied change and its `score.changed` entries, so operators can count how often interviews bear out
// the prior evidence. Ids, enum values only; nothing scores from it. `outcome` null: the rating counts as none.
export const interviewOutcome = assessment
  .table(
    'interview_outcome',
    {
      workspaceId: uuid('workspace_id').notNull(),
      jobId: uuid('job_id').notNull(),
      // The interviews module's opaque interview id: its scorecard.
      scorecardId: uuid('scorecard_id').notNull(),
      priorSnapshotId: uuid('prior_snapshot_id')
        .notNull()
        .references(() => result.id, { onDelete: 'cascade' }),
      competencyId: uuid('competency_id').notNull(),
      rating: text({ enum: RATINGS }).notNull(),
      priorStrength: text('prior_strength', { enum: STRENGTHS }),
      outcome: text({ enum: OUTCOMES }),
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.scorecardId, t.competencyId] }),
      index('interview_outcome_created_idx').on(t.workspaceId, t.createdAt),
      check(
        'interview_outcome_rating_check',
        sql`${t.rating} in ('not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown')`,
      ),
      check(
        'interview_outcome_prior_strength_check',
        sql`${t.priorStrength} in ('strong', 'medium', 'supporting', 'claim')`,
      ),
      check('interview_outcome_outcome_check', sql`${t.outcome} in ('confirmed', 'contradicted', 'new_evidence')`),
      tenantPolicy('interview_outcome_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// Handled message ids of the assessment consumers (AIV-P0-015).
export const inbox = inboxTable(assessment);
