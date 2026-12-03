import { inboxTable, outboxTable } from '@credalent/db/outbox';
import { tenantPolicy } from '@credalent/db/tenant-policy';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { GUIDE_STATUSES, type GuideGap } from '../domain/guide.ts';
import { STATUSES } from '../domain/interview.ts';
import { MAX_ROUNDS, ROUND_FORMATS, type RoundPlan } from '../domain/roundPlan.ts';
import { RECOMMENDATIONS, type ScorecardDraft } from '../domain/scorecard.ts';
import { FINDINGS, PROPOSAL_STATUSES, SUMMARY_STATUSES } from '../domain/summary.ts';
import { LINE_TEXT_MAX, PROPOSAL_NOTES, SPEAKER_ROLES } from '../domain/transcript.ts';

export const interviews = pgSchema('interviews');

// application_id, job_id, candidate_id, interviewer_user_id and rubric_version_id are opaque ids of other modules'
// records: no foreign keys across modules (AGENTS.md 3.3).
export const interview = interviews
  .table(
    'interview',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      applicationId: uuid('application_id').notNull(),
      jobId: uuid('job_id').notNull(),
      // shortcut: candidate_id and application_id are copied when the interview is created; a duplicate merge afterwards
      // (AIV-P1-018) leaves the merged person's id here, and, when both applied to the job, the emptied application's id.
      // Move both in the merge, as evidence's records are, when interviews show names (AIV-P2-002).
      candidateId: uuid('candidate_id').notNull(),
      // The round's number on the job's plan (AIV-P2-095); name and format are copied from the plan when planned, null
      // for an interview planned before plans existed (it reads "Round N").
      round: integer().notNull(),
      roundName: text('round_name'),
      roundFormat: text('round_format', { enum: ROUND_FORMATS }),
      interviewerUserId: uuid('interviewer_user_id').notNull(),
      scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
      status: text({ enum: STATUSES }).notNull(),
      rubricVersionId: uuid('rubric_version_id').notNull(),
      competencyIds: uuid('competency_ids').array().notNull(),
      // The call's meeting link (AIV-P1-197, ADR-019): checked by meetingUrlSchema, never logged.
      meetingUrl: text('meeting_url'),
      createdBy: uuid('created_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      unique('interview_workspace_id_key').on(t.workspaceId, t.id),
      // No one-per-application-and-round constraint: a panel round can hold several interviews, one per interviewer.
      index('interview_status_idx').on(t.workspaceId, t.status, t.scheduledAt),
      // Must match MAX_ROUNDS and ROUND_FORMATS (domain/roundPlan.ts) and STATUSES (domain/interview.ts); changing any
      // needs a migration.
      check('interview_round_check', sql`${t.round} between 1 and ${sql.raw(String(MAX_ROUNDS))}`),
      check('interview_round_format_check', sql`${t.roundFormat} in ('video_call', 'phone', 'in_person')`),
      check(
        'interview_status_check',
        sql`${t.status} in ('to_schedule', 'scheduled', 'in_progress', 'scorecard_due', 'completed', 'cancelled')`,
      ),
      // A scheduled interview has a time; one still to schedule has none.
      check(
        'interview_scheduled_at_check',
        sql`(${t.status} <> 'scheduled' or ${t.scheduledAt} is not null) and (${t.status} <> 'to_schedule' or ${t.scheduledAt} is null)`,
      ),
      // Must match MEETING_URL_MAX (domain/meetingLink.ts).
      check('interview_meeting_url_check', sql`char_length(${t.meetingUrl}) <= 2000`),
      tenantPolicy('interview_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// An interviewer's unsubmitted scorecard (AIV-P2-004), one per interview: per competency a rating, a note and the marks
// on its questions, and a recommendation. Nothing reads it to score: the assessment changes only on submit (AIV-P2-006).
// No overall, communication, confidence or attitude column, here or inside `competencies` (domain/scorecard.ts).
export const scorecardDrafts = interviews
  .table(
    'scorecard_drafts',
    {
      interviewId: uuid('interview_id').primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      competencies: jsonb().$type<ScorecardDraft['competencies']>().notNull(),
      recommendation: text({ enum: RECOMMENDATIONS }),
      updatedBy: uuid('updated_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      // A draft belongs to an interview of its own workspace and goes when the interview does.
      foreignKey({
        name: 'scorecard_drafts_interview_fk',
        columns: [t.workspaceId, t.interviewId],
        foreignColumns: [interview.workspaceId, interview.id],
      }).onDelete('cascade'),
      // Must list exactly RECOMMENDATIONS (domain/scorecard.ts); changing it needs a migration.
      check(
        'scorecard_drafts_recommendation_check',
        sql`${t.recommendation} in ('shortlist', 'more_evidence', 'not_recommended')`,
      ),
      tenantPolicy('scorecard_drafts_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// An interview's guide (AIV-P2-003), written once by the worker after InterviewScheduled.v1: per competency the
// questions, the candidate-facing description and the live task, citing evidence item ids. `gaps` holds questions about
// a candidate's work: it stays here and is never logged or sent in an event (AGENTS.md 1.2).
export const guides = interviews
  .table(
    'guides',
    {
      interviewId: uuid('interview_id').primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      status: text({ enum: GUIDE_STATUSES }).notNull(),
      gaps: jsonb().$type<GuideGap[]>().notNull(),
      promptVersion: text('prompt_version'),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      // A guide belongs to an interview of its own workspace and goes when the interview does.
      foreignKey({
        name: 'guides_interview_fk',
        columns: [t.workspaceId, t.interviewId],
        foreignColumns: [interview.workspaceId, interview.id],
      }).onDelete('cascade'),
      // Must list exactly GUIDE_STATUSES (domain/guide.ts); changing it needs a migration.
      check('guides_status_check', sql`${t.status} in ('ready', 'no_gaps', 'failed')`),
      // Only a ready guide has questions, and it names the prompt that wrote them.
      check(
        'guides_ready_check',
        sql`(${t.status} = 'ready') = (jsonb_array_length(${t.gaps}) > 0 and ${t.promptVersion} is not null)`,
      ),
      tenantPolicy('guides_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A meeting summary a member pasted on an interview (AIV-P1-115). `text` is the interviewer's words about a candidate:
// it stays in this column and is never logged, sent in an event or copied to the audit log (AGENTS.md 1.2).
export const meetingSummaries = interviews
  .table(
    'meeting_summaries',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      interviewId: uuid('interview_id').notNull(),
      authorUserId: uuid('author_user_id').notNull(),
      // Null for a stored transcript's analysis (AIV-P2-101), which reads `transcript_id`'s lines: the call's words stay
      // in one place and go with its purge.
      text: text(),
      transcriptId: uuid('transcript_id'),
      status: text({ enum: SUMMARY_STATUSES }).notNull(),
      unusual: boolean().notNull(),
      promptVersion: text('prompt_version'),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      unique('meeting_summaries_workspace_id_key').on(t.workspaceId, t.id),
      index('meeting_summaries_interview_idx').on(t.workspaceId, t.interviewId, t.createdAt),
      // A summary belongs to an interview of its own workspace and goes when the interview does.
      foreignKey({
        name: 'meeting_summaries_interview_fk',
        columns: [t.workspaceId, t.interviewId],
        foreignColumns: [interview.workspaceId, interview.id],
      }).onDelete('cascade'),
      // Must list exactly SUMMARY_STATUSES (domain/summary.ts); changing it needs a migration.
      check(
        'meeting_summaries_status_check',
        sql`${t.status} in ('analysing', 'waiting', 'failed', 'refused', 'proposed', 'applied', 'filled', 'declined')`,
      ),
      check('meeting_summaries_text_check', sql`char_length(${t.text}) between 1 and 60000`),
      check('meeting_summaries_source_check', sql`(${t.text} is null) <> (${t.transcriptId} is null)`),
      tenantPolicy('meeting_summaries_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// What a summary proposes for each competency its interview tests: a proposal only. Nothing reads it to score; the
// assessment changes through its own command when a person applies (AGENTS.md 1.5).
export const summaryProposals = interviews
  .table(
    'summary_proposals',
    {
      summaryId: uuid('summary_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      workspaceId: uuid('workspace_id').notNull(),
      finding: text({ enum: FINDINGS }).notNull(),
      excerpt: text(),
      excerptStart: integer('excerpt_start'),
      excerptEnd: integer('excerpt_end'),
      reason: text(),
      // A stored transcript's excerpt: its line's offset into the call, and why a finding was dropped (AIV-P2-101).
      excerptAtMs: integer('excerpt_at_ms'),
      note: text({ enum: PROPOSAL_NOTES }),
      proposedStrength: text('proposed_strength', { enum: ['claim', 'medium'] }),
      status: text({ enum: PROPOSAL_STATUSES }).notNull(),
    },
    (t) => [
      // One proposal a competency: a second analysis of the same summary can never add a second set.
      primaryKey({ columns: [t.summaryId, t.competencyId] }),
      foreignKey({
        name: 'summary_proposals_summary_fk',
        columns: [t.workspaceId, t.summaryId],
        foreignColumns: [meetingSummaries.workspaceId, meetingSummaries.id],
      }).onDelete('cascade'),
      // Must list exactly FINDINGS and PROPOSAL_STATUSES (domain/summary.ts); changing either needs a migration.
      check(
        'summary_proposals_finding_check',
        sql`${t.finding} in ('not_mentioned', 'not_shown', 'partly_shown', 'clearly_shown', 'strongly_shown')`,
      ),
      check('summary_proposals_status_check', sql`${t.status} in ('proposed', 'applied', 'declined')`),
      // Must list exactly PROPOSAL_NOTES (domain/transcript.ts); a dropped finding fills nothing.
      check(
        'summary_proposals_note_check',
        sql`${t.note} in ('led_by_interviewer', 'unclear') and ${t.finding} = 'not_mentioned' or ${t.note} is null`,
      ),
      // SAFETY: never Strong: a summary is the interviewer's word (AGENTS.md 1.6).
      check('summary_proposals_strength_check', sql`${t.proposedStrength} in ('claim', 'medium')`),
      // A finding about the summary cites its excerpt; one the summary does not cover has none.
      check('summary_proposals_excerpt_check', sql`(${t.finding} = 'not_mentioned') = (${t.excerpt} is null)`),
      tenantPolicy('summary_proposals_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// Events written in the same transaction as the change; the relay sends them to Service Bus (AIV-P0-014).
// A job's interview rounds (AIV-P2-095), or the workspace default every job's plan starts from (`job_id` null). A job
// with no row uses the default; a workspace with no default uses BUILT_IN_PLAN. `job_id` is the jobs module's opaque id.
export const roundPlans = interviews
  .table(
    'round_plans',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      jobId: uuid('job_id'),
      rounds: jsonb().$type<RoundPlan>().notNull(),
      updatedBy: uuid('updated_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      // One plan per job and one default per workspace.
      unique('round_plans_job_key').on(t.workspaceId, t.jobId).nullsNotDistinct(),
      check(
        'round_plans_rounds_check',
        sql`jsonb_typeof(${t.rounds}) = 'array' and jsonb_array_length(${t.rounds}) between 1 and ${sql.raw(String(MAX_ROUNDS))}`,
      ),
      tenantPolicy('round_plans_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The candidate's consent answers for an interview (AIV-P1-200), append-only: the newest one at a time is the answer
// in force. AIV-P2-099 reads `transcription`; the candidate's page that writes the rows, and its audit, are AIV-P1-200's.
export const candidateConsents = interviews
  .table(
    'candidate_consents',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      interviewId: uuid('interview_id').notNull(),
      transcription: boolean().notNull(),
      challenges: boolean().notNull(),
      extraTime: boolean('extra_time').notNull(),
      wordingVersion: text('wording_version').notNull(),
      answeredAt: timestamp('answered_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      index('candidate_consents_interview_idx').on(t.workspaceId, t.interviewId, t.answeredAt),
      foreignKey({
        name: 'candidate_consents_interview_fk',
        columns: [t.workspaceId, t.interviewId],
        foreignColumns: [interview.workspaceId, interview.id],
      }).onDelete('cascade'),
      tenantPolicy('candidate_consents_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A call transcript kept by speaker (AIV-P2-099). The row outlives its lines: the daily purge deletes the lines past
// `purge_after` and sets `purged_at`, so the interview still reads "Transcript deleted after 30 days".
export const transcripts = interviews
  .table(
    'transcripts',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      interviewId: uuid('interview_id').notNull(),
      source: text({ enum: ['upload', 'teams'] }).notNull(),
      createdBy: uuid('created_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
      purgeAfter: timestamp('purge_after', { withTimezone: true }).notNull(),
      purgedAt: timestamp('purged_at', { withTimezone: true }),
    },
    (t) => [
      unique('transcripts_workspace_id_key').on(t.workspaceId, t.id),
      index('transcripts_interview_idx').on(t.workspaceId, t.interviewId, t.createdAt),
      index('transcripts_purge_idx')
        .on(t.workspaceId, t.purgeAfter)
        .where(sql`${t.purgedAt} is null`),
      foreignKey({
        name: 'transcripts_interview_fk',
        columns: [t.workspaceId, t.interviewId],
        foreignColumns: [interview.workspaceId, interview.id],
      }).onDelete('cascade'),
      check('transcripts_source_check', sql`${t.source} in ('upload', 'teams')`),
      tenantPolicy('transcripts_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// One line of a transcript: the speaker's role, never their name, and the line's offsets into the call. `text` is
// candidate personal data: database only, never logged, sent in an event or copied to the audit log (AGENTS.md 1.2).
export const transcriptLines = interviews
  .table(
    'transcript_lines',
    {
      transcriptId: uuid('transcript_id').notNull(),
      sequence: integer().notNull(),
      workspaceId: uuid('workspace_id').notNull(),
      role: text({ enum: SPEAKER_ROLES }).notNull(),
      startMs: integer('start_ms').notNull(),
      endMs: integer('end_ms').notNull(),
      text: text().notNull(),
    },
    (t) => [
      primaryKey({ columns: [t.transcriptId, t.sequence] }),
      foreignKey({
        name: 'transcript_lines_transcript_fk',
        columns: [t.workspaceId, t.transcriptId],
        foreignColumns: [transcripts.workspaceId, transcripts.id],
      }).onDelete('cascade'),
      // Must list exactly SPEAKER_ROLES and match LINE_TEXT_MAX (domain/transcript.ts); changing either needs a migration.
      check('transcript_lines_role_check', sql`${t.role} in ('candidate', 'interviewer', 'other', 'unclear')`),
      check('transcript_lines_text_check', sql`char_length(${t.text}) between 1 and ${sql.raw(String(LINE_TEXT_MAX))}`),
      check('transcript_lines_offsets_check', sql`${t.startMs} >= 0 and ${t.endMs} >= ${t.startMs}`),
      tenantPolicy('transcript_lines_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

export const outbox = outboxTable(interviews);

// Handled message ids of the summary analysis consumer (AIV-P0-015).
export const inbox = inboxTable(interviews);
