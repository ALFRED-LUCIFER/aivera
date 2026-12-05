import { inboxTable, outboxTable } from '@credalent/db/outbox';
import { tenantPolicy } from '@credalent/db/tenant-policy';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  foreignKey,
  index,
  integer,
  jsonb,
  pgPolicy,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { CV_PARSE_STATUSES, NOTE_REASONS } from '../domain/cv.ts';
import { DOCUMENT_READ_STATUSES } from '../domain/document.ts';
import { LINK_READ_STATUSES } from '../domain/link.ts';
import { COMPARISON_METHODS, COMPARISON_OUTCOMES } from '../domain/corroboration.ts';
import { PROVENANCES, SOURCE_KINDS, STRENGTHS } from '../domain/evidence.ts';
import { DUPLICATE_RESOLUTIONS } from '../domain/fingerprint.ts';
import { GAP_KINDS, MAPPING_FAILURE_REASONS, type RunSource, type StoredChange } from '../domain/mapping.ts';
import { PROFILE_EXPANSION_STATUSES, REPOSITORY_READ_STATUSES, REPOSITORY_VIAS } from '../domain/repository.ts';
import { DEFAULT_FOLLOW_UP, DELIVERY_FAILURES, REQUEST_CHANNELS, REQUEST_STATUSES } from '../domain/request.ts';
import {
  type Citation,
  COVERAGE_GAPS,
  GRADE_REASONS,
  SIGNAL_KINDS,
  SIGNAL_WEIGHTS,
  SKILL_GRADES,
} from '../domain/skill-signals/classify.ts';

export const evidence = pgSchema('evidence');

const tz = { withTimezone: true } as const;

// label, url, check_method and every item's text are candidate personal data (PERSONAL_DATA_FIELDS): never log a row.
export const source = evidence
  .table(
    'source',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      // The candidates module's person id: an opaque id, no foreign key across modules (AGENTS.md 3.3).
      candidateId: uuid('candidate_id').notNull(),
      kind: text({ enum: SOURCE_KINDS }).notNull(),
      label: text().notNull(),
      url: text(),
      blobFileId: text('blob_file_id'),
      capturedAt: timestamp('captured_at', tz).notNull(),
      checkedAt: timestamp('checked_at', tz),
      checkMethod: text('check_method'),
      // No default: every insert states it (AGENTS.md 1.1).
      synthetic: boolean().notNull(),
      createdAt: timestamp('created_at', tz).notNull(),
      // The SimHash of the source's text (AIV-P1-071); null when it carried too little signal. Never the text itself.
      textFingerprint: text('text_fingerprint'),
    },
    (t) => [
      // Every row about a source names its candidate through this key, ON UPDATE CASCADE: a duplicate merge (AIV-P1-018)
      // moves a source to another candidate and its reads, items, notes and flags follow.
      unique('source_workspace_candidate_key').on(t.workspaceId, t.id, t.candidateId),
      // Must list exactly SOURCE_KINDS (domain/evidence.ts); changing it needs a new migration.
      check(
        'source_kind_check',
        sql`${t.kind} in ('cv', 'repository', 'document', 'shipped_product', 'reference_call', 'portal_submission', 'interview_note')`,
      ),
      check('source_url_check', sql`${t.url} is null or ${t.url} like 'https://%'`),
      check('source_text_fingerprint_check', sql`${t.textFingerprint} ~ '^[0-9a-f]{16}$'`),
      // FileClean.v1 finds the CV sources waiting for a file (AIV-P1-025).
      index('source_blob_file_idx').on(t.workspaceId, t.blobFileId),
      // Every read of a candidate's sources (AIV-P2-061).
      index('source_candidate_idx').on(t.workspaceId, t.candidateId),
      // One CV source per candidate and file, so a redelivered or repeated arrival parses it once (AIV-P1-079).
      uniqueIndex('source_cv_file_key')
        .on(t.workspaceId, t.candidateId, t.blobFileId)
        .where(sql`${t.kind} = 'cv'`),
      tenantPolicy('source_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// One run of evidence mapping (AIV-P1-027) for a candidate, a job and its approved rubric version, with the prompt and
// model it ran on and its "What would change this" list. Runs are never deleted when a new version is mapped: earlier
// runs and their items stay for audit, and reads take the newest run per candidate and job.
export const mapping = evidence
  .table(
    'mapping',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      // The jobs module's job and rubric version ids: opaque, no foreign key across modules.
      jobId: uuid('job_id').notNull(),
      rubricVersionId: uuid('rubric_version_id').notNull(),
      promptVersion: text('prompt_version').notNull(),
      model: text().notNull(),
      // Up to three checks, each closing a gap or a capped item of this run; the text is candidate data (never logged).
      changes: jsonb().$type<StoredChange[]>().notNull(),
      // Sources left out of the model call as too long to read automatically (AIV-P2-062).
      tooLongSourceIds: uuid('too_long_source_ids')
        .array()
        .notNull()
        .default(sql`'{}'`),
      // Links dropped because their quote is not in their source (AIV-P1-156); a count, never the quote.
      uncitedLinkCount: integer('uncited_link_count').notNull().default(0),
      // Each source sent to the model, its fingerprint (a hash) and the links the model gave for it, spans only, so the
      // next run reuses them while the source is unchanged (AIV-P1-260). Empty for runs before it: those map again.
      sources: jsonb().$type<RunSource[]>().notNull().default([]),
      // A hash of everything the run stored but its ids and time: a re-run that would store the same stores nothing.
      digest: text(),
      createdAt: timestamp('created_at', tz).notNull(),
    },
    (t) => [
      unique('mapping_workspace_id_key').on(t.workspaceId, t.id),
      index('mapping_candidate_job_idx').on(t.workspaceId, t.candidateId, t.jobId, t.createdAt),
      check('mapping_changes_check', sql`jsonb_array_length(${t.changes}) <= 3`),
      check('mapping_uncited_link_count_check', sql`${t.uncitedLinkCount} >= 0`),
      tenantPolicy('mapping_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A candidate's evidence mapping for a job that failed for good (AIV-P1-165): an answer no redelivery can fix, or the
// last delivery. Written in its own transaction, since the delivery's rolls back; a later run's success deletes it, and
// so does a person's "Try again" on a `failed` one. The recruiter sees "Could not assess" until then, or for a `refused`
// one (AIV-P1-167) "Not assessed automatically", with no retry.
export const mappingFailure = evidence
  .table(
    'mapping_failure',
    {
      workspaceId: uuid('workspace_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      // The jobs module's job id: opaque, no foreign key across modules.
      jobId: uuid('job_id').notNull(),
      failedAt: timestamp('failed_at', tz).notNull(),
      reason: text({ enum: MAPPING_FAILURE_REASONS }).notNull().default('failed'),
    },
    (t) => [
      primaryKey({ name: 'mapping_failure_pkey', columns: [t.workspaceId, t.candidateId, t.jobId] }),
      // Must list exactly MAPPING_FAILURE_REASONS (domain/mapping.ts); changing it needs a new migration.
      check('mapping_failure_reason_check', sql`${t.reason} in ('failed', 'refused')`),
      tenantPolicy('mapping_failure_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

export const item = evidence
  .table(
    'item',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      excerpt: text().notNull(),
      excerptSpan: text('excerpt_span'),
      provenance: text({ enum: PROVENANCES }).notNull(),
      strength: text({ enum: STRENGTHS }).notNull(),
      limit: text('limit_statement').notNull(),
      // A CV role's dates as written and their page (AIV-P1-251); null on every other item.
      dateExcerpt: text('date_excerpt'),
      dateExcerptSpan: text('date_excerpt_span'),
      synthetic: boolean().notNull(),
      createdAt: timestamp('created_at', tz).notNull(),
      // The mapping run that cited this excerpt (AIV-P1-027); null for an item recorded from its source.
      mappingId: uuid('mapping_id'),
    },
    (t) => [
      foreignKey({
        name: 'item_mapping_fk',
        columns: [t.workspaceId, t.mappingId],
        foreignColumns: [mapping.workspaceId, mapping.id],
      }),
      // Includes the workspace and candidate, so an item cannot cite another workspace's or candidate's source.
      foreignKey({
        name: 'item_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      unique('item_workspace_id_key').on(t.workspaceId, t.id),
      index('item_candidate_idx').on(t.workspaceId, t.candidateId, t.createdAt, t.id),
      // Must list exactly PROVENANCES and STRENGTHS (domain/evidence.ts); changing them needs a new migration.
      check(
        'item_provenance_check',
        sql`${t.provenance} in ('corroborated', 'submitted', 'claim', 'contradictory', 'awaiting-defence')`,
      ),
      check('item_strength_check', sql`${t.strength} in ('strong', 'medium', 'supporting', 'claim')`),
      // The domain's checkItem rules again, so no write path can store a claim above Supporting or an item with no limit.
      check(
        'item_claim_strength_check',
        sql`${t.provenance} not in ('claim', 'awaiting-defence') or ${t.strength} in ('supporting', 'claim')`,
      ),
      check('item_limit_check', sql`btrim(${t.limit}) <> ''`),
      check('item_excerpt_check', sql`btrim(${t.excerpt}) <> ''`),
      tenantPolicy('item_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

export const competencyLink = evidence
  .table(
    'competency_link',
    {
      workspaceId: uuid('workspace_id').notNull(),
      itemId: uuid('item_id').notNull(),
      // The jobs module's job and competency ids: opaque, no foreign key across modules.
      jobId: uuid('job_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      // 0 until the item is mapped to a level (AIV-P1-027); 0 adds nothing to a score.
      level: smallint().notNull().default(0),
    },
    (t) => [
      primaryKey({ name: 'competency_link_pkey', columns: [t.workspaceId, t.itemId, t.competencyId] }),
      foreignKey({
        name: 'competency_link_item_fk',
        columns: [t.workspaceId, t.itemId],
        foreignColumns: [item.workspaceId, item.id],
      }),
      index('competency_link_job_idx').on(t.workspaceId, t.jobId),
      check('competency_link_level_check', sql`${t.level} between 0 and 5`),
      tenantPolicy('competency_link_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// "Also submitted by another applicant" (AIV-P1-071): two different candidates' near-duplicate sources, both in this
// workspace (the foreign keys include it). Neutral; a person resolves it with a reason, audited.
export const duplicateFlag = evidence
  .table(
    'duplicate_flag',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      otherSourceId: uuid('other_source_id').notNull(),
      otherCandidateId: uuid('other_candidate_id').notNull(),
      similarity: doublePrecision().notNull(),
      resolution: text({ enum: DUPLICATE_RESOLUTIONS }),
      resolvedBy: uuid('resolved_by'),
      resolvedAt: timestamp('resolved_at', tz),
      createdAt: timestamp('created_at', tz).notNull(),
    },
    (t) => [
      foreignKey({
        name: 'duplicate_flag_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      foreignKey({
        name: 'duplicate_flag_other_source_fk',
        columns: [t.workspaceId, t.otherSourceId, t.otherCandidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      unique('duplicate_flag_pair_key').on(t.workspaceId, t.sourceId, t.otherSourceId),
      index('duplicate_flag_candidate_idx').on(t.workspaceId, t.candidateId),
      index('duplicate_flag_other_candidate_idx').on(t.workspaceId, t.otherCandidateId),
      check('duplicate_flag_candidates_check', sql`${t.candidateId} <> ${t.otherCandidateId}`),
      check('duplicate_flag_similarity_check', sql`${t.similarity} between 0 and 1`),
      // Must list exactly DUPLICATE_RESOLUTIONS (domain/fingerprint.ts); changing it needs a new migration.
      check(
        'duplicate_flag_resolution_check',
        sql`${t.resolution} in ('shared_group_project', 'same_template', 'needs_follow_up')`,
      ),
      // Resolved means a reason, a person and a time, together.
      check(
        'duplicate_flag_resolved_check',
        sql`(${t.resolution} is null) = (${t.resolvedBy} is null) and (${t.resolution} is null) = (${t.resolvedAt} is null)`,
      ),
      tenantPolicy('duplicate_flag_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A GitHub repository read (AIV-P1-026): who commits are matched to, and what was measured. The login and emails are
// candidate personal data (PERSONAL_DATA_FIELDS). Measured columns stay null until the read succeeds.
export const repositoryRead = evidence
  .table(
    'repository_read',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      // The normalised https://github.com/<owner>/<repo> (domain/repository.ts), so spellings of one repository match.
      url: text().notNull(),
      // Null when the candidate supplied no login (AIV-P1-076): commits then match by the emails only.
      githubLogin: text('github_login'),
      emails: text().array().notNull(),
      // Set when a GitHub profile in a CV led to the read (AIV-P1-112); it never changes how authorship is judged.
      via: text({ enum: REPOSITORY_VIAS }),
      status: text({ enum: REPOSITORY_READ_STATUSES }).notNull(),
      totalCommits: integer('total_commits'),
      authoredCommits: integer('authored_commits'),
      generatedOnlyCommits: integer('generated_only_commits'),
      generatedChecked: integer('generated_checked'),
      commitsTruncated: boolean('commits_truncated'),
      languages: jsonb().$type<Record<string, number>>(),
      pushedAt: timestamp('pushed_at', tz),
      hasTests: boolean('has_tests'),
      hasCi: boolean('has_ci'),
      // The skill-signal scan's coverage (AIV-P1-072): files counted outside ignored paths, and the first gap, if any.
      filesInspected: integer('files_inspected'),
      coverageGap: text('coverage_gap', { enum: COVERAGE_GAPS }),
      // The classifier version that found the stored signals (SKILL_SIGNALS_VERSION, AIV-P1-182); reads made before the
      // column existed read as 1, so the refresh re-reads them.
      skillSignalsVersion: integer('skill_signals_version').notNull().default(1),
    },
    (t) => [
      primaryKey({ name: 'repository_read_pkey', columns: [t.workspaceId, t.sourceId] }),
      // One read per candidate and repository, whichever path or spelling the link came by (AIV-P1-076).
      unique('repository_read_candidate_url_key').on(t.workspaceId, t.candidateId, t.url),
      foreignKey({
        name: 'repository_read_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      // Must list exactly REPOSITORY_READ_STATUSES (domain/repository.ts); changing it needs a new migration.
      check('repository_read_status_check', sql`${t.status} in ('pending', 'read', 'not_accessible', 'fork')`),
      // A read repository has its numbers; generated-only commits are a subset of the checked authored ones.
      check(
        'repository_read_counts_check',
        sql`${t.status} <> 'read' or (${t.authoredCommits} between 0 and ${t.totalCommits}
          and ${t.generatedChecked} between 0 and ${t.authoredCommits}
          and ${t.generatedOnlyCommits} between 0 and ${t.generatedChecked})`,
      ),
      // Must list exactly COVERAGE_GAPS (domain/skill-signals/classify.ts); changing it needs a new migration.
      check(
        'repository_read_coverage_gap_check',
        sql`${t.coverageGap} in ('unreadable', 'rate_limited', 'truncated_listing', 'file_cap', 'oversized_file')`,
      ),
      check('repository_read_files_inspected_check', sql`${t.filesInspected} >= 0`),
      check('repository_read_skill_signals_version_check', sql`${t.skillSignalsVersion} >= 1`),
      // Must list exactly REPOSITORY_VIAS (domain/repository.ts); changing it needs a new migration.
      check('repository_read_via_check', sql`${t.via} in ('cv_profile')`),
      tenantPolicy('repository_read_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A GitHub profile a CV links (AIV-P1-112), expanded by the worker into repository reads. The login is candidate
// personal data: never in an event or a log line. No foreign keys across modules: opaque ids.
export const profileExpansion = evidence
  .table(
    'profile_expansion',
    {
      workspaceId: uuid('workspace_id').notNull(),
      id: uuid().notNull(),
      candidateId: uuid('candidate_id').notNull(),
      login: text().notNull(),
      synthetic: boolean().notNull(),
      status: text({ enum: PROFILE_EXPANSION_STATUSES }).notNull(),
      queued: integer(),
    },
    (t) => [
      primaryKey({ name: 'profile_expansion_pkey', columns: [t.workspaceId, t.id] }),
      // One expansion per candidate and profile, so a re-parse or a redelivery expands it once.
      unique('profile_expansion_candidate_login_key').on(t.workspaceId, t.candidateId, t.login),
      // Must list exactly PROFILE_EXPANSION_STATUSES (domain/repository.ts); changing it needs a new migration.
      check('profile_expansion_status_check', sql`${t.status} in ('pending', 'expanded', 'not_expandable')`),
      tenantPolicy('profile_expansion_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A pull request the candidate authored, merged into a repository they do not own (AIV-P1-026); one evidence item each.
export const mergedPullRequest = evidence
  .table(
    'merged_pull_request',
    {
      workspaceId: uuid('workspace_id').notNull(),
      itemId: uuid('item_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      // owner/name on GitHub.
      repository: text().notNull(),
      number: integer().notNull(),
      mergedAt: timestamp('merged_at', tz).notNull(),
      // The merging account's login; null when GitHub no longer names it (a deleted account).
      mergedBy: text('merged_by'),
      selfMerged: boolean('self_merged').notNull(),
    },
    (t) => [
      primaryKey({ name: 'merged_pull_request_pkey', columns: [t.workspaceId, t.itemId] }),
      foreignKey({
        name: 'merged_pull_request_item_fk',
        columns: [t.workspaceId, t.itemId],
        foreignColumns: [item.workspaceId, item.id],
      }),
      // A pull request is one item per candidate, however many of their repositories are read.
      unique('merged_pull_request_candidate_key').on(t.workspaceId, t.candidateId, t.repository, t.number),
      tenantPolicy('merged_pull_request_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// An evidence request (AIV-P1-037): one open request per candidate per job, with its follow-up policy. The message
// and each item's claim text are candidate personal data (never logged).
export const request = evidence
  .table(
    'request',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      // Opaque ids of the candidates and jobs modules, and the identity user who created it.
      candidateId: uuid('candidate_id').notNull(),
      jobId: uuid('job_id').notNull(),
      requestedBy: uuid('requested_by').notNull(),
      message: text(),
      status: text({ enum: REQUEST_STATUSES }).notNull(),
      followUpAfterDays: smallint('follow_up_after_days').notNull().default(DEFAULT_FOLLOW_UP.afterDays),
      followUpMaxCount: smallint('follow_up_max_count').notNull().default(DEFAULT_FOLLOW_UP.maxCount),
      // Automatic reminders sent (AIV-P1-040): moved one slot at a time, so each is sent at most once.
      followUpsSent: smallint('follow_ups_sent').notNull().default(0),
      sentAt: timestamp('sent_at', tz),
      // How it was sent (AIV-P1-204); a draft keeps the default until it is sent.
      sentChannel: text('sent_channel', { enum: REQUEST_CHANNELS }).notNull().default('email'),
      createdAt: timestamp('created_at', tz).notNull(),
      // When the worker turned the sent answers into evidence (AIV-P1-042); null before, and for a request not answered.
      ingestedAt: timestamp('ingested_at', tz),
      // The notifications module's id of the request's latest email (AIV-P1-170): only its own failure is recorded.
      emailMessageId: uuid('email_message_id'),
      // That email was not delivered, and how (AIV-P1-170); null while none failed. The status stays as it was.
      deliveryFailedAt: timestamp('delivery_failed_at', tz),
      deliveryFailure: text('delivery_failure', { enum: DELIVERY_FAILURES }),
      // The repository read (a CV-profile source held by the authorship cap) whose GitHub login the request asks the
      // candidate to confirm (AIV-P1-187), and the login she confirmed: her own claim, which never lifts the cap.
      loginSourceId: uuid('login_source_id'),
      confirmedLogin: text('confirmed_login'),
    },
    (t) => [
      unique('request_workspace_id_key').on(t.workspaceId, t.id),
      // One open request per candidate per job; a closed one may be followed by a new one.
      uniqueIndex('request_open_key')
        .on(t.workspaceId, t.candidateId, t.jobId)
        .where(sql`${t.status} <> 'closed'`),
      // Must list exactly REQUEST_STATUSES (domain/request.ts); changing it needs a new migration.
      check('request_status_check', sql`${t.status} in ('draft', 'sent', 'opened', 'answered', 'quiet', 'closed')`),
      check('request_sent_check', sql`(${t.status} = 'draft') = (${t.sentAt} is null) or ${t.status} = 'closed'`),
      // Never more than two automatic reminders (AIV-P1-040), and never more sent than the request allows.
      check(
        'request_follow_up_check',
        sql`${t.followUpAfterDays} >= 1 and ${t.followUpMaxCount} between 0 and 2 and ${t.followUpsSent} between 0 and ${t.followUpMaxCount}`,
      ),
      // Must list exactly REQUEST_CHANNELS; a link is never followed up automatically (follow-ups are emails).
      check(
        'request_sent_channel_check',
        sql`${t.sentChannel} in ('email', 'link') and (${t.sentChannel} = 'email' or ${t.followUpMaxCount} = 0)`,
      ),
      // Must list exactly DELIVERY_FAILURES; a failure always has its time.
      check(
        'request_delivery_check',
        sql`(${t.deliveryFailure} is null) = (${t.deliveryFailedAt} is null) and (${t.deliveryFailure} is null or ${t.deliveryFailure} in ('failed', 'bounced'))`,
      ),
      // A confirmed login answers the login item only, and is one GitHub would accept, lower-cased (confirmedLoginOf).
      check(
        'request_confirmed_login_check',
        sql`${t.confirmedLogin} is null or (${t.loginSourceId} is not null and ${t.confirmedLogin} ~ '^[a-z0-9]([a-z0-9]|-[a-z0-9]){0,38}$' and length(${t.confirmedLogin}) <= 39)`,
      ),
      tenantPolicy('request_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// One line per open claim the request asks about: the competency and the claim's own words.
export const requestItem = evidence
  .table(
    'request_item',
    {
      workspaceId: uuid('workspace_id').notNull(),
      requestId: uuid('request_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      itemId: uuid('item_id').notNull(),
      claim: text().notNull(),
    },
    (t) => [
      primaryKey({ name: 'request_item_pkey', columns: [t.workspaceId, t.requestId, t.competencyId] }),
      foreignKey({
        name: 'request_item_request_fk',
        columns: [t.workspaceId, t.requestId],
        foreignColumns: [request.workspaceId, request.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'request_item_item_fk',
        columns: [t.workspaceId, t.itemId],
        foreignColumns: [item.workspaceId, item.id],
      }),
      tenantPolicy('request_item_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// The upload portal's link (AIV-P1-041): only the SHA-256 of the token is stored, so a database read cannot open it.
export const portalToken = evidence
  .table(
    'portal_token',
    {
      workspaceId: uuid('workspace_id').notNull(),
      requestId: uuid('request_id').notNull(),
      tokenHash: text('token_hash').notNull(),
      expiresAt: timestamp('expires_at', tz).notNull(),
      createdAt: timestamp('created_at', tz).notNull(),
    },
    (t) => [
      primaryKey({ name: 'portal_token_pkey', columns: [t.workspaceId, t.requestId] }),
      unique('portal_token_hash_key').on(t.tokenHash),
      foreignKey({
        name: 'portal_token_request_fk',
        columns: [t.workspaceId, t.requestId],
        foreignColumns: [request.workspaceId, request.id],
      }).onDelete('cascade'),
      check('portal_token_hash_check', sql`${t.tokenHash} ~ '^[0-9a-f]{64}$'`),
      tenantPolicy('portal_token_tenant_isolation', t.workspaceId),
      // The portal's one cross-workspace read: aivera_public finds a token's workspace by its hash (grants.sql), and
      // everything else is read in that workspace's scoped transaction. Reads only, as that role only, and only the
      // row whose hash the transaction set in `app.portal_token_hash`: the role can never list the links.
      pgPolicy('portal_token_public_read', {
        as: 'permissive',
        for: 'select',
        using: sql`current_user = 'aivera_public' and ${t.tokenHash} = nullif(current_setting('app.portal_token_hash', true), '')`,
      }),
    ],
  )
  .enableRLS();

// What the candidate gave for one request item on the portal (AIV-P1-041): a link, an uploaded file (a `portal` file
// of the files module, an opaque id), or "rather in the interview". Saved as a draft, then sent; candidate personal data.
export const requestAnswer = evidence
  .table(
    'request_answer',
    {
      workspaceId: uuid('workspace_id').notNull(),
      requestId: uuid('request_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      link: text(),
      fileId: uuid('file_id'),
      interview: boolean().notNull(),
      updatedAt: timestamp('updated_at', tz).notNull(),
    },
    (t) => [
      primaryKey({ name: 'request_answer_pkey', columns: [t.workspaceId, t.requestId, t.competencyId] }),
      foreignKey({
        name: 'request_answer_item_fk',
        columns: [t.workspaceId, t.requestId, t.competencyId],
        foreignColumns: [requestItem.workspaceId, requestItem.requestId, requestItem.competencyId],
      }).onDelete('cascade'),
      check(
        'request_answer_link_check',
        sql`${t.link} is null or (length(${t.link}) <= 2048 and ${t.link} ~ '^https?://')`,
      ),
      tenantPolicy('request_answer_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A listed GitHub profile Credalent could not read (AIV-P1-210), asked for as its own request item with the
// candidate's answer on it: a repository link, or "rather in the interview". At most one per request (the key). It
// names no competency and is never read as evidence (AIV-P1-042 reads request_answer only), so it counts zero. The
// link is candidate personal data.
export const requestProfileItem = evidence
  .table(
    'request_profile_item',
    {
      workspaceId: uuid('workspace_id').notNull(),
      requestId: uuid('request_id').notNull(),
      expansionId: uuid('expansion_id').notNull(),
      link: text(),
      interview: boolean().notNull().default(false),
      updatedAt: timestamp('updated_at', tz),
    },
    (t) => [
      primaryKey({ name: 'request_profile_item_pkey', columns: [t.workspaceId, t.requestId] }),
      foreignKey({
        name: 'request_profile_item_request_fk',
        columns: [t.workspaceId, t.requestId],
        foreignColumns: [request.workspaceId, request.id],
      }).onDelete('cascade'),
      // The seed reset deletes expansions before requests: the item goes with its expansion.
      foreignKey({
        name: 'request_profile_item_expansion_fk',
        columns: [t.workspaceId, t.expansionId],
        foreignColumns: [profileExpansion.workspaceId, profileExpansion.id],
      }).onDelete('cascade'),
      check(
        'request_profile_item_link_check',
        sql`${t.link} is null or (length(${t.link}) <= 2048 and ${t.link} ~ '^https?://')`,
      ),
      tenantPolicy('request_profile_item_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A source made from what the candidate sent on the portal (AIV-P1-042), one row per competency its ask named: mapping
// links it to those competencies only, and the candidate's deletion request removes exactly these sources.
export const portalSubmission = evidence
  .table(
    'portal_submission',
    {
      workspaceId: uuid('workspace_id').notNull(),
      requestId: uuid('request_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
    },
    (t) => [
      primaryKey({ name: 'portal_submission_pkey', columns: [t.workspaceId, t.sourceId, t.competencyId] }),
      foreignKey({
        name: 'portal_submission_request_fk',
        columns: [t.workspaceId, t.requestId],
        foreignColumns: [request.workspaceId, request.id],
      }).onDelete('cascade'),
      foreignKey({
        name: 'portal_submission_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      })
        .onDelete('cascade')
        .onUpdate('cascade'),
      index('portal_submission_request_idx').on(t.workspaceId, t.requestId),
      tenantPolicy('portal_submission_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// What one file of a read repository showed about a skill (AIV-P1-072): the path and a sanitised detail, never the
// file's contents, which are read in memory and dropped. Replaced on every read of the source.
export const repositorySkillSignal = evidence
  .table(
    'repository_skill_signal',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      position: integer().notNull(),
      skill: text().notNull(),
      path: text().notNull(),
      kind: text({ enum: SIGNAL_KINDS }).notNull(),
      weight: text({ enum: SIGNAL_WEIGHTS }).notNull(),
      detail: text().notNull(),
    },
    (t) => [
      primaryKey({ name: 'repository_skill_signal_pkey', columns: [t.workspaceId, t.sourceId, t.position] }),
      foreignKey({
        name: 'repository_skill_signal_read_fk',
        columns: [t.workspaceId, t.sourceId],
        foreignColumns: [repositoryRead.workspaceId, repositoryRead.sourceId],
      }),
      // Must list exactly SIGNAL_KINDS and SIGNAL_WEIGHTS (domain/skill-signals/classify.ts).
      check('repository_skill_signal_kind_check', sql`${t.kind} in ('manifest', 'config', 'path', 'readme')`),
      check('repository_skill_signal_weight_check', sql`${t.weight} in ('code', 'declaration')`),
      check('repository_skill_signal_detail_check', sql`char_length(${t.detail}) <= 160`),
      tenantPolicy('repository_skill_signal_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A read repository's grade for one target skill of one rubric version's competency (AIV-P1-072), with up to six
// citations. NO_EVIDENCE and UNABLE_TO_VERIFY are never a negative signal (AGENTS.md 1.6).
export const repositorySkillGrade = evidence
  .table(
    'repository_skill_grade',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      // The jobs module's rubric version and competency ids: opaque, no foreign key across modules.
      rubricVersionId: uuid('rubric_version_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      skill: text().notNull(),
      grade: text({ enum: SKILL_GRADES }).notNull(),
      reason: text({ enum: GRADE_REASONS }).notNull(),
      citations: jsonb().$type<Citation[]>().notNull(),
    },
    (t) => [
      primaryKey({
        name: 'repository_skill_grade_pkey',
        columns: [t.workspaceId, t.sourceId, t.rubricVersionId, t.competencyId, t.skill],
      }),
      foreignKey({
        name: 'repository_skill_grade_read_fk',
        columns: [t.workspaceId, t.sourceId],
        foreignColumns: [repositoryRead.workspaceId, repositoryRead.sourceId],
      }),
      index('repository_skill_grade_rubric_idx').on(t.workspaceId, t.rubricVersionId),
      // Must list exactly SKILL_GRADES and GRADE_REASONS (domain/skill-signals/classify.ts).
      check(
        'repository_skill_grade_grade_check',
        sql`${t.grade} in ('STRONG', 'PARTIAL', 'NO_EVIDENCE', 'UNABLE_TO_VERIFY')`,
      ),
      check(
        'repository_skill_grade_reason_check',
        sql`${t.reason} in ('code_corroborated', 'code_files', 'declaration_only', 'single_code_file', 'not_found',
          'not_detectable', 'unreadable', 'rate_limited', 'truncated_listing', 'file_cap', 'oversized_file')`,
      ),
      check('repository_skill_grade_citations_check', sql`jsonb_array_length(${t.citations}) <= 6`),
      tenantPolicy('repository_skill_grade_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A rubric competency nothing backs after a mapping run (AIV-P1-027): evidence to request (AIV-P1-037), never negative
// evidence and never a reason to reject (AGENTS.md 1.6).
export const evidenceGap = evidence
  .table(
    'evidence_gap',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      mappingId: uuid('mapping_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      kind: text({ enum: GAP_KINDS }).notNull(),
      // The repository scan's coverage behind `not_found` or `unable_to_verify`; null for `no_evidence`.
      filesInspected: integer('files_inspected'),
      coverageReason: text('coverage_reason', { enum: GRADE_REASONS }),
    },
    (t) => [
      foreignKey({
        name: 'evidence_gap_mapping_fk',
        columns: [t.workspaceId, t.mappingId],
        foreignColumns: [mapping.workspaceId, mapping.id],
      }),
      unique('evidence_gap_workspace_id_key').on(t.workspaceId, t.id),
      unique('evidence_gap_competency_key').on(t.workspaceId, t.mappingId, t.competencyId),
      // Must list exactly GAP_KINDS (domain/mapping.ts); changing it needs a new migration.
      check('evidence_gap_kind_check', sql`${t.kind} in ('not_found', 'unable_to_verify', 'no_evidence')`),
      check(
        'evidence_gap_coverage_check',
        sql`(${t.kind} = 'no_evidence') = (${t.filesInspected} is null)
          and (${t.filesInspected} is null) = (${t.coverageReason} is null) and ${t.filesInspected} >= 0`,
      ),
      tenantPolicy('evidence_gap_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A CV parse (AIV-P1-025): pending until the worker has read the clean file; then waiting, parsed, unreadable, refused or failed.
export const cvParse = evidence
  .table(
    'cv_parse',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      status: text({ enum: CV_PARSE_STATUSES }).notNull(),
      // When the parse was last asked for (its source's creation or a retry); pending past PARSE_GIVE_UP_MS reads failed.
      requestedAt: timestamp('requested_at', tz).notNull().defaultNow(),
    },
    (t) => [
      primaryKey({ name: 'cv_parse_pkey', columns: [t.workspaceId, t.sourceId] }),
      foreignKey({
        name: 'cv_parse_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      // Must list exactly CV_PARSE_STATUSES (domain/cv.ts); changing it needs a new migration.
      check(
        'cv_parse_status_check',
        sql`${t.status} in ('pending', 'waiting', 'parsed', 'unreadable', 'refused', 'failed')`,
      ),
      tenantPolicy('cv_parse_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A document's read (AIV-P1-028): pending until the worker has read the clean file; then read, unreadable or failed.
// Its text is held by the source's items (one per page), never here.
export const documentRead = evidence
  .table(
    'document_read',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      status: text({ enum: DOCUMENT_READ_STATUSES }).notNull(),
    },
    (t) => [
      primaryKey({ name: 'document_read_pkey', columns: [t.workspaceId, t.sourceId] }),
      foreignKey({
        name: 'document_read_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      // Must list exactly DOCUMENT_READ_STATUSES (domain/document.ts); changing it needs a new migration.
      check('document_read_status_check', sql`${t.status} in ('pending', 'read', 'unreadable', 'failed')`),
      tenantPolicy('document_read_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// A shipped-product or write-up link's read (AIV-P1-077). `url` is the link exactly as supplied (an http or
// credentialed one is kept to show "We could not open this link" beside it, as text, never as a link) and `title` the
// page's title: candidate personal data, never logged.
export const linkRead = evidence
  .table(
    'link_read',
    {
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      url: text().notNull(),
      status: text({ enum: LINK_READ_STATUSES }).notNull(),
      title: text(),
    },
    (t) => [
      primaryKey({ name: 'link_read_pkey', columns: [t.workspaceId, t.sourceId] }),
      foreignKey({
        name: 'link_read_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      // One read per candidate and link, so a repeated or redelivered arrival reads it once.
      unique('link_read_candidate_url_key').on(t.workspaceId, t.candidateId, t.url),
      // Must list exactly LINK_READ_STATUSES (domain/link.ts); changing it needs a new migration.
      check('link_read_status_check', sql`${t.status} in ('pending', 'read', 'not_reachable', 'failed')`),
      tenantPolicy('link_read_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// "Unusual content in this source" (AIV-P1-025, AIV-P1-070): text in a source aimed at an AI or hidden in the file. The
// excerpt quotes the candidate's source: personal data, never logged. A note changes no score, strength or stage.
export const sourceNote = evidence
  .table(
    'source_note',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      sourceId: uuid('source_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      reason: text({ enum: NOTE_REASONS }).notNull(),
      excerpt: text().notNull(),
      excerptSpan: text('excerpt_span'),
      createdAt: timestamp('created_at', tz).notNull(),
    },
    (t) => [
      foreignKey({
        name: 'source_note_source_fk',
        columns: [t.workspaceId, t.sourceId, t.candidateId],
        foreignColumns: [source.workspaceId, source.id, source.candidateId],
      }).onUpdate('cascade'),
      index('source_note_source_idx').on(t.workspaceId, t.sourceId),
      // Must list exactly NOTE_REASONS (domain/cv.ts); changing it needs a new migration.
      check('source_note_reason_check', sql`${t.reason} in ('instruction', 'role_marker', 'tool_call', 'hidden_text')`),
      check('source_note_excerpt_check', sql`btrim(${t.excerpt}) <> ''`),
      tenantPolicy('source_note_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// Two cited items of one mapping run compared (AIV-P1-029): an agreement fact, or a contradiction that shows both items
// as "Contradictory" and keeps them out of the backed score until a person resolves it with a note and a limit. The
// note and limit are candidate data (never logged).
export const comparison = evidence
  .table(
    'comparison',
    {
      id: uuid().primaryKey(),
      workspaceId: uuid('workspace_id').notNull(),
      candidateId: uuid('candidate_id').notNull(),
      // The jobs module's job and competency ids: opaque, no foreign key across modules.
      jobId: uuid('job_id').notNull(),
      mappingId: uuid('mapping_id').notNull(),
      competencyId: uuid('competency_id').notNull(),
      itemId: uuid('item_id').notNull(),
      otherItemId: uuid('other_item_id').notNull(),
      outcome: text({ enum: COMPARISON_OUTCOMES }).notNull(),
      // Rows before AIV-P1-078 were all the numeric pre-check's.
      method: text({ enum: COMPARISON_METHODS }).notNull().default('numeric_precheck'),
      // The identity user who resolved it.
      resolvedBy: uuid('resolved_by'),
      resolvedAt: timestamp('resolved_at', tz),
      resolutionNote: text('resolution_note'),
      resolutionLimit: text('resolution_limit'),
      // The source the person let stand (AIV-P2-063), one of the pair's; null while open or when both stand.
      resolutionStandingSourceId: uuid('resolution_standing_source_id'),
      createdAt: timestamp('created_at', tz).notNull(),
    },
    (t) => [
      foreignKey({
        name: 'comparison_mapping_fk',
        columns: [t.workspaceId, t.mappingId],
        foreignColumns: [mapping.workspaceId, mapping.id],
      }),
      foreignKey({
        name: 'comparison_item_fk',
        columns: [t.workspaceId, t.itemId],
        foreignColumns: [item.workspaceId, item.id],
      }),
      foreignKey({
        name: 'comparison_other_item_fk',
        columns: [t.workspaceId, t.otherItemId],
        foreignColumns: [item.workspaceId, item.id],
      }),
      index('comparison_candidate_job_idx').on(t.workspaceId, t.candidateId, t.jobId),
      index('comparison_mapping_idx').on(t.workspaceId, t.mappingId),
      // A pair already compared, and the comparisons an item leads (AIV-P2-061).
      index('comparison_items_idx').on(t.itemId, t.otherItemId),
      // Must list exactly COMPARISON_OUTCOMES (domain/corroboration.ts); changing it needs a new migration.
      check('comparison_outcome_check', sql`${t.outcome} in ('agreement', 'contradiction')`),
      // Must list exactly COMPARISON_METHODS; the AI comparison only ever flags contradictions (AIV-P1-078).
      check(
        'comparison_method_check',
        sql`${t.method} in ('numeric_precheck', 'ai') and (${t.method} = 'numeric_precheck' or ${t.outcome} = 'contradiction')`,
      ),
      check('comparison_items_check', sql`${t.itemId} <> ${t.otherItemId}`),
      // Resolved all at once, with a note and a limit, and only a contradiction.
      check(
        'comparison_resolution_check',
        sql`(${t.resolvedAt} is null) = (${t.resolvedBy} is null)
          and (${t.resolvedAt} is null) = (coalesce(btrim(${t.resolutionNote}), '') = '')
          and (${t.resolvedAt} is null) = (coalesce(btrim(${t.resolutionLimit}), '') = '')
          and (${t.resolvedAt} is null or ${t.outcome} = 'contradiction')
          and (${t.resolvedAt} is not null or ${t.resolutionStandingSourceId} is null)`,
      ),
      tenantPolicy('comparison_tenant_isolation', t.workspaceId),
    ],
  )
  .enableRLS();

// Handled message ids of the evidence consumers (AIV-P0-015).
export const inbox = inboxTable(evidence);

// Events written in the same transaction as the change; the relay sends them to Service Bus (AIV-P0-014).
export const outbox = outboxTable(evidence);
