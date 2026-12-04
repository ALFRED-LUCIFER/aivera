import { inboxTable } from '@credalent/db/outbox';
import { tenantPolicy } from '@credalent/db/tenant-policy';
import { sql } from 'drizzle-orm';
import { boolean, check, doublePrecision, pgSchema, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { METRIC_KEYS } from '../domain/metrics.ts';

export const insights = pgSchema('insights');

// Read models kept by the event consumers (composition.ts). The ids are other modules' opaque ids: no foreign keys
// across modules (AGENTS.md 3.3), and no personal data: counts are made from ids alone.

/** An interview scheduled (`InterviewScheduled.v1`) or held (`InterviewCompleted.v1`, `completed_at` set). */
export const interview = insights
  .table(
    'interview',
    {
      workspaceId: uuid('workspace_id').notNull(),
      interviewId: uuid('interview_id').notNull(),
      jobId: uuid('job_id').notNull(),
      completedAt: timestamp('completed_at', { withTimezone: true }),
      // AIV-P2-026: the candidate's application (null on rows kept before it was stored) and whether the job's hiring
      // owner holds the interview, as they stood at the last event.
      applicationId: uuid('application_id'),
      byHiringOwner: boolean('by_hiring_owner').notNull().default(false),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.interviewId] }),
      tenantPolicy('interview_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

/** One hire completed on a job; written by the hire completion consumer (AIV-P2-032). */
export const hire = insights
  .table(
    'hire',
    {
      workspaceId: uuid('workspace_id').notNull(),
      applicationId: uuid('application_id').notNull(),
      jobId: uuid('job_id').notNull(),
      completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.applicationId] }),
      tenantPolicy('hire_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

/** A pack member's recorded decision (`DecisionsRecorded.v1`): `accepted` when the hiring owner chose `advance`. */
export const shortlistDecision = insights
  .table(
    'shortlist_decision',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      jobId: uuid('job_id').notNull(),
      accepted: boolean().notNull(),
      // On hold, neither accepted nor declined; rows kept before this column read as not held.
      held: boolean().notNull().default(false),
      decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.packId, t.candidateId] }),
      tenantPolicy('shortlist_decision_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

/**
 * A decision pack made ready (`PackReady.v1`, AIV-P2-026): time to decision runs from here to its first decision.
 * shortcut: no backfill: packs made ready before this table, and interviews kept before `application_id`, are not
 * counted (time to decision and candidates interviewed read from new events); backfill from the decisions and interviews
 * modules if a pilot workspace has history from before this deploy.
 */
export const pack = insights
  .table(
    'pack',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      jobId: uuid('job_id').notNull(),
      readyAt: timestamp('ready_at', { withTimezone: true }).notNull(),
    },
    (t) => [primaryKey({ columns: [t.workspaceId, t.packId] }), tenantPolicy('pack_tenant_isolation', t.workspaceId)],
  )
  .enableRLS();

/** The workspace's own baseline for a metric, with where it came from; none means the illustrative one is shown. */
export const workspaceBaseline = insights
  .table(
    'workspace_baseline',
    {
      workspaceId: uuid('workspace_id').notNull(),
      metric: text({ enum: METRIC_KEYS }).notNull(),
      value: doublePrecision().notNull(),
      source: text().notNull(),
      enteredBy: uuid('entered_by').notNull(),
      enteredAt: timestamp('entered_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.workspaceId, t.metric] }),
      // Must list exactly METRIC_KEYS (domain/metrics.ts); a new metric with a baseline needs a migration.
      check(
        'workspace_baseline_metric_check',
        sql`${t.metric} in ('interviews_per_completed_hire', 'shortlist_acceptance_rate', 'evidence_coverage', 'time_to_decision', 'candidates_interviewed_per_completed_hire', 'hiring_manager_hours_per_hire')`,
      ),
      check('workspace_baseline_value_check', sql`${t.value} > 0`),
      check('workspace_baseline_source_check', sql`btrim(${t.source}) <> '' and char_length(${t.source}) <= 200`),
      tenantPolicy('workspace_baseline_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

export const inbox = inboxTable(insights);
