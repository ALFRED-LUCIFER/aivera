import { inboxTable, outboxTable } from '@credalent/db/outbox';
import { tenantPolicy } from '@credalent/db/tenant-policy';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  integer,
  jsonb,
  pgPolicy,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { LANGUAGE_MAX, LANGUAGES_MAX } from '../domain/facts.ts';
import { DECISIONS, STATUSES } from '../domain/pack.ts';
import { CLIENT_CHOICES, type ClientView, type TimeRange } from '../domain/share.ts';
import { SUMMARY_STATUSES, type MemberSummary } from '../domain/summary.ts';

export const decisions = pgSchema('decisions');

// job_id, rubric_version_id, candidate_id, assessment_id and the user ids are opaque ids of other modules' records: no
// foreign keys across modules (AGENTS.md 3.3).
export const pack = decisions
  .table(
    'pack',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      jobId: uuid('job_id').notNull(),
      rubricVersionId: uuid('rubric_version_id').notNull(),
      name: text().notNull(),
      preparedBy: uuid('prepared_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      preparedAt: timestamp('prepared_at', { withTimezone: true }).notNull(),
      status: text({ enum: STATUSES }).notNull(),
      // The demo seed's packs (AIV-P2-089); the app role may update `status` only, so this never flips.
      synthetic: boolean().notNull().default(false),
    },
    (t) => [
      unique('pack_workspace_id_key').on(t.workspaceId, t.id),
      // Must list exactly STATUSES (domain/pack.ts); changing it needs a migration.
      check('pack_status_check', sql`${t.status} in ('draft', 'ready', 'decided')`),
      // NAME_MAX (domain/pack.ts).
      check('pack_name_check', sql`btrim(${t.name}) <> '' and char_length(${t.name}) <= 120`),
      tenantPolicy('pack_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A member is its candidate's assessment snapshot when the pack was prepared. The app role may not UPDATE or DELETE
// this table (0001_force_rls_and_grants.sql), so a later score change cannot reach a snapshot and a member cannot be dropped.
// shortcut: candidate_id is copied when the member is added; a duplicate merge afterwards (AIV-P1-018) leaves the
// merged person's id here. Move it in the merge, as evidence's records are, when the pack page shows names (AIV-P2-011).
export const packMember = decisions
  .table(
    'pack_member',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      assessmentId: uuid('assessment_id').notNull(),
      backedScore: integer('backed_score').notNull(),
      upperBound: integer('upper_bound').notNull(),
      position: integer().notNull(),
      // Who added the member, from the injected clock (AIV-P1-139); null on members added before these were stored.
      addedBy: uuid('added_by'),
      addedAt: timestamp('added_at', { withTimezone: true }),
    },
    (t) => [
      // A candidate appears once per pack.
      primaryKey({ name: 'pack_member_pkey', columns: [t.workspaceId, t.packId, t.candidateId] }),
      // Includes the workspace, so a member cannot point at another workspace's pack (FK checks skip RLS).
      foreignKey({
        name: 'pack_member_pack_fk',
        columns: [t.workspaceId, t.packId],
        foreignColumns: [pack.workspaceId, pack.id],
      }),
      unique('pack_member_position_key').on(t.workspaceId, t.packId, t.position),
      check('pack_member_position_check', sql`${t.position} >= 0`),
      check('pack_member_added_check', sql`(${t.addedBy} is null) = (${t.addedAt} is null)`),
      check(
        'pack_member_score_check',
        sql`${t.backedScore} >= 0 and ${t.backedScore} <= ${t.upperBound} and ${t.upperBound} <= 100`,
      ),
      tenantPolicy('pack_member_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The decision recorded on one member, once. Append-only: the app role may not UPDATE or DELETE it.
export const decision = decisions
  .table(
    'decision',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      decision: text({ enum: DECISIONS }).notNull(),
      decidedBy: uuid('decided_by').notNull(),
      decidedAt: timestamp('decided_at', { withTimezone: true }).notNull(),
      // A person's free text about a candidate: never log a row (AGENTS.md 1.2).
      note: text().notNull(),
    },
    (t) => [
      // One decision per member.
      primaryKey({ name: 'decision_pkey', columns: [t.workspaceId, t.packId, t.candidateId] }),
      // Only a member of the pack can be decided on.
      foreignKey({
        name: 'decision_member_fk',
        columns: [t.workspaceId, t.packId, t.candidateId],
        foreignColumns: [packMember.workspaceId, packMember.packId, packMember.candidateId],
      }),
      // Must list exactly DECISIONS (domain/pack.ts); changing it needs a migration.
      check('decision_decision_check', sql`${t.decision} in ('advance', 'hold', 'do_not_advance')`),
      // NOTE_MAX (domain/pack.ts).
      check('decision_note_check', sql`btrim(${t.note}) <> '' and char_length(${t.note}) <= 1000`),
      tenantPolicy('decision_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A member's strengths, risks, Round 1 finding and Credalent's recommendation (AIV-P2-011), written once by the worker
// for the snapshot the member joined with. The app role may not UPDATE or DELETE it
// (0004_force_rls_member_summaries.sql).
export const memberSummary = decisions
  .table(
    'member_summary',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      status: text({ enum: SUMMARY_STATUSES }).notNull(),
      promptVersion: text('prompt_version'),
      // Generated text and quotes about a candidate: never log a row (AGENTS.md 1.2). Parsed on read (domain/summary.ts).
      summary: jsonb().$type<MemberSummary>(),
      // From the injected clock (AGENTS.md 3.9).
      createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      // One summary per member.
      primaryKey({ name: 'member_summary_pkey', columns: [t.workspaceId, t.packId, t.candidateId] }),
      foreignKey({
        name: 'member_summary_member_fk',
        columns: [t.workspaceId, t.packId, t.candidateId],
        foreignColumns: [packMember.workspaceId, packMember.packId, packMember.candidateId],
      }),
      // Must list exactly SUMMARY_STATUSES (domain/summary.ts); changing it needs a migration.
      check('member_summary_status_check', sql`${t.status} in ('ready', 'unavailable')`),
      // Text only when ready, and a ready summary names its prompt.
      check(
        'member_summary_ready_check',
        sql`(${t.status} = 'ready') = (${t.summary} is not null) and (${t.status} = 'ready') = (${t.promptVersion} is not null)`,
      ),
      tenantPolicy('member_summary_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The recruiter's note for the hiring owner on a pack (AIV-P1-174), not checked by Credalent; null once cleared. The app
// role may insert and update it, never delete it (0008_force_rls_pack_facts.sql). Free text that may name a candidate:
// never log a row (AGENTS.md 1.2).
// shortcut: these rows and member_facts outlive a candidate's erasure, as the pack's other rows do; AIV-P3-014 (delete
// my data) must add both tables to its delete.
export const packNote = decisions
  .table(
    'pack_note',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      note: text(),
      updatedBy: uuid('updated_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ name: 'pack_note_pkey', columns: [t.workspaceId, t.packId] }),
      foreignKey({
        name: 'pack_note_pack_fk',
        columns: [t.workspaceId, t.packId],
        foreignColumns: [pack.workspaceId, pack.id],
      }),
      // NOTE_MAX (domain/pack.ts), trimmed by packNoteSchema (domain/facts.ts).
      check(
        'pack_note_note_check',
        sql`${t.note} is null or (${t.note} = btrim(${t.note}) and ${t.note} <> '' and char_length(${t.note}) <= 1000)`,
      ),
      tenantPolicy('pack_note_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// What the recruiter knows about one member and Credalent has not checked (AIV-P1-174): every column optional. Its own
// table, since the app role may not update pack_member; insert and update only, as pack_note. The limits are
// memberFactsSchema's (domain/facts.ts). Candidate personal data: never log a row (AGENTS.md 1.2).
export const memberFacts = decisions
  .table(
    'member_facts',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      noticeDays: integer('notice_days'),
      // A monthly range in integer minor units with its currency (AGENTS.md 3.8).
      salaryMinMinor: integer('salary_min_minor'),
      salaryMaxMinor: integer('salary_max_minor'),
      salaryCurrency: text('salary_currency'),
      location: text(),
      languages: text()
        .array()
        .notNull()
        .default(sql`'{}'::text[]`),
      availability: text(),
      updatedBy: uuid('updated_by').notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    },
    (t) => [
      primaryKey({ name: 'member_facts_pkey', columns: [t.workspaceId, t.packId, t.candidateId] }),
      foreignKey({
        name: 'member_facts_member_fk',
        columns: [t.workspaceId, t.packId, t.candidateId],
        foreignColumns: [packMember.workspaceId, packMember.packId, packMember.candidateId],
      }),
      check('member_facts_notice_check', sql`${t.noticeDays} between 0 and 180`),
      // All three or none (num_nonnulls, since a comparison with a null passes a CHECK); SALARY_CURRENCIES.
      check(
        'member_facts_salary_check',
        sql`num_nonnulls(${t.salaryMinMinor}, ${t.salaryMaxMinor}, ${t.salaryCurrency}) in (0, 3) and (${t.salaryMinMinor} is null or (${t.salaryMinMinor} > 0 and ${t.salaryMinMinor} <= ${t.salaryMaxMinor} and ${t.salaryCurrency} in ('AED', 'SAR')))`,
      ),
      check(
        'member_facts_location_check',
        sql`${t.location} = btrim(${t.location}) and ${t.location} <> '' and char_length(${t.location}) <= 80`,
      ),
      // Up to LANGUAGES_MAX entries of 1 to LANGUAGE_MAX characters with no control character: a CHECK takes no
      // subquery, so the entries are read joined by a newline.
      check(
        'member_facts_languages_check',
        sql`cardinality(${t.languages}) = 0 or (array_position(${t.languages}, null) is null and array_to_string(${t.languages}, chr(10)) ~ ${sql.raw(`'^[^[:cntrl:]]{1,${LANGUAGE_MAX}}([[:cntrl:]][^[:cntrl:]]{1,${LANGUAGE_MAX}}){0,${LANGUAGES_MAX - 1}}$'`)})`,
      ),
      check(
        'member_facts_availability_check',
        sql`${t.availability} = btrim(${t.availability}) and ${t.availability} <> '' and char_length(${t.availability}) <= 120`,
      ),
      tenantPolicy('member_facts_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A pack shared with a client by a secure link (AIV-P2-013). Only the SHA-256 of the token is stored, so a database read
// cannot open a link. `view` is the client read model as the recruiter previewed it: summaries and sources, never a file
// URL or contact detail (AGENTS.md 1.9). The app role may update the revocation and last-open columns only, and never
// delete a share (0010_force_rls_pack_share.sql). Candidate personal data in `view`: never log a row (AGENTS.md 1.2).
// shortcut: a share's view outlives a candidate's erasure, as the pack's rows do; AIV-P3-014 (delete my data) must add it.
export const packShare = decisions
  .table(
    'pack_share',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      tokenHash: text('token_hash').notNull(),
      clientName: text('client_name').notNull(),
      clientEmail: text('client_email').notNull(),
      view: jsonb().$type<ClientView>().notNull(),
      sharedBy: uuid('shared_by').notNull(),
      // From the injected clock (AGENTS.md 3.9).
      sharedAt: timestamp('shared_at', { withTimezone: true }).notNull(),
      expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
      revokedAt: timestamp('revoked_at', { withTimezone: true }),
      revokedBy: uuid('revoked_by'),
      lastOpenedAt: timestamp('last_opened_at', { withTimezone: true }),
      // When the client sent their choices (AIV-P2-014): once per link, then the page is read-only.
      respondedAt: timestamp('responded_at', { withTimezone: true }),
      // AIV-P1-268: the day the client is asked to answer by (the workspace's calendar), whether to remind them once when
      // it passes with no answer, and when the worker did. The app role may update only `reminder_sent_at` of these.
      answerBy: date('answer_by', { mode: 'string' }),
      remind: boolean().notNull().default(false),
      reminderSentAt: timestamp('reminder_sent_at', { withTimezone: true }),
    },
    (t) => [
      unique('pack_share_workspace_id_key').on(t.workspaceId, t.id),
      unique('pack_share_token_hash_key').on(t.tokenHash),
      foreignKey({
        name: 'pack_share_pack_fk',
        columns: [t.workspaceId, t.packId],
        foreignColumns: [pack.workspaceId, pack.id],
      }),
      check('pack_share_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
      // CLIENT_NAME_MAX (domain/share.ts).
      check('pack_share_client_name_check', sql`btrim(${t.clientName}) <> '' and char_length(${t.clientName}) <= 120`),
      check('pack_share_client_email_check', sql`char_length(${t.clientEmail}) between 3 and 254`),
      check('pack_share_expiry_check', sql`${t.expiresAt} > ${t.sharedAt}`),
      check('pack_share_revoked_check', sql`(${t.revokedAt} is null) = (${t.revokedBy} is null)`),
      // A reminder needs a day to remind after.
      check('pack_share_remind_check', sql`not ${t.remind} or ${t.answerBy} is not null`),
      tenantPolicy('pack_share_tenant_isolation', t.workspaceId),
      // The client page's one cross-workspace read: aivera_public finds a link's workspace by its hash (grants.sql), and
      // everything else is read in that workspace's scoped transaction. Reads only, as that role only, and only the row
      // whose hash the transaction set in `app.pack_share_token_hash`: the role can never list the links.
      pgPolicy('pack_share_public_read', {
        as: 'permissive',
        for: 'select',
        using: sql`current_user = 'aivera_public' and ${t.tokenHash} = nullif(current_setting('app.pack_share_token_hash', true), '')`,
      }),
    ],
  )
  .enableRLS();

// The client's choice and optional feedback on one candidate of a shared pack (AIV-P2-014): what the client said, never a
// hiring decision, and it moves no stage (AGENTS.md 1.5). Written once per link, with the share's `responded_at`; the app
// role may not change or delete it (0012_force_rls_client_response.sql). Free text about a candidate: never log a row.
// shortcut: these rows outlive a candidate's erasure, as the share's view does; AIV-P3-014 must add them.
export const clientResponse = decisions
  .table(
    'client_response',
    {
      workspaceId: uuid('workspace_id').notNull(),
      shareId: uuid('share_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      choice: text({ enum: CLIENT_CHOICES }).notNull(),
      feedback: text(),
      // "I'll join the interview" and the times that suit them (AIV-P1-282), with an Interview choice only.
      willJoin: boolean('will_join').notNull().default(false),
      times: jsonb()
        .$type<TimeRange[]>()
        .notNull()
        .default(sql`'[]'::jsonb`),
    },
    (t) => [
      primaryKey({ name: 'client_response_pkey', columns: [t.workspaceId, t.shareId, t.candidateId] }),
      foreignKey({
        name: 'client_response_share_fk',
        columns: [t.workspaceId, t.shareId],
        foreignColumns: [packShare.workspaceId, packShare.id],
      }),
      // Must list exactly CLIENT_CHOICES (domain/share.ts).
      check('client_response_choice_check', sql`${t.choice} in ('interview', 'hold', 'pass', 'question')`),
      // A question carries its text (AIV-P1-269).
      check('client_response_question_check', sql`${t.choice} <> 'question' or ${t.feedback} is not null`),
      // FEEDBACK_MAX (domain/share.ts).
      check(
        'client_response_feedback_check',
        sql`${t.feedback} is null or (btrim(${t.feedback}) <> '' and char_length(${t.feedback}) <= 1000)`,
      ),
      // Joining and its times go with an Interview choice; JOIN_TIMES_MAX (domain/share.ts).
      check(
        'client_response_join_check',
        sql`(${t.choice} = 'interview' or (not ${t.willJoin} and ${t.times} = '[]'::jsonb)) and jsonb_array_length(${t.times}) <= 3`,
      ),
      tenantPolicy('client_response_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A hire the hiring owner recorded on a member they advanced (AIV-P2-032). Append-only: the app role may not UPDATE or
// DELETE it (0014_force_rls_hire.sql). Its note is free text about a candidate: never log a row.
// shortcut: like pack_note and member_facts, a hire outlives a candidate's erasure; AIV-P3-014 must add it to its delete.
export const hire = decisions
  .table(
    'hire',
    {
      workspaceId: uuid('workspace_id').notNull(),
      packId: uuid('pack_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      jobId: uuid('job_id').notNull(),
      recordedBy: uuid('recorded_by').notNull(),
      recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
      // A person's free text about a candidate: never log a row (AGENTS.md 1.2).
      note: text().notNull(),
    },
    (t) => [
      primaryKey({ name: 'hire_pkey', columns: [t.workspaceId, t.packId, t.candidateId] }),
      // Only a decided member can be hired; the use case also requires the decision to be `advance`.
      foreignKey({
        name: 'hire_decision_fk',
        columns: [t.workspaceId, t.packId, t.candidateId],
        foreignColumns: [decision.workspaceId, decision.packId, decision.candidateId],
      }),
      // One opening per job (the shortcut on `Hire`, domain/pack.ts): a job is hired for once, whichever pack.
      unique('hire_job_unique').on(t.workspaceId, t.jobId),
      // NOTE_MAX (domain/pack.ts).
      check('hire_note_check', sql`btrim(${t.note}) <> '' and char_length(${t.note}) <= 1000`),
      tenantPolicy('hire_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// Events written in the same transaction as the change; the relay sends them to Service Bus (AIV-P0-014).
export const outbox = outboxTable(decisions);

// One row per message the worker's summary job has handled (AIV-P2-011), so a redelivery is skipped.
export const inbox = inboxTable(decisions);
