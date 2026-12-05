// An audit entry: who did what to which record, when and why (AGENTS.md 1.5, 3.6). Entries are never changed.
import { z } from 'zod';

/** Adding an action also needs a migration for the `entry_action_check` constraint (infrastructure/schema.ts). */
export const ACTIONS = [
  'rubric.approved',
  'rubric.submitted',
  'rubric.saved',
  'rubric.returned',
  'score.changed',
  'candidate.merged',
  'decision.recorded',
  'assistant.confirmed',
  'member.role_changed',
  'workspace.created',
  'workspace.type_changed',
  'client.added',
  'client.renamed',
  'client.archived',
  'job_access.granted',
  'job_access.revoked',
  'job.created',
  'member.added',
  'workspace.purged',
  'job.published',
  'job.unpublished',
  'ai_budget.changed',
  'workspace.suspended',
  'workspace.reactivated',
  'workspace.approved',
  'workspace.rejected',
  'workspace.settings_changed',
  'member.invited',
  'invitation.revoked',
  'invitation.accepted',
  'member.removed',
  'job.stage_changed',
  'evidence.flag_resolved',
  'evidence_request.created',
  'evidence_request.sent',
  'evidence_request.closed',
  'evidence_request.edited',
  'evidence.contradiction_resolved',
  'candidate.renamed',
  'job.hiring_owner_changed',
  'evidence.level_changed',
  'candidate.unmerged',
  'intake.batch_confirmed',
  'file.link_issued',
  'application.stage_changed',
  'pack.created',
  'pack.member_added',
  // AIV-P1-165: a person asked for a failed CV read or evidence mapping to run again.
  'evidence.retried',
  // AIV-P1-174: the recruiter's pack note and what they know about a member; the changed fields' names, never values.
  'pack.note.updated',
  'pack.member.facts.updated',
  // AIV-P1-197: an interview's meeting link was set, changed or removed; the tool's name, never the link.
  'interview.meeting_link_set',
  'interview.meeting_link_removed',
  // AIV-P1-204: a link request's portal link was replaced; the old one opens nothing. Never the token.
  'evidence_request.link_reissued',
  // AIV-P1-205: an invitation's link was replaced; the old one opens nothing. Never the token or the email.
  'invitation.link_reissued',
  // AIV-P1-206: a job closed or reopened, with the stages before and after; the reason is the note.
  'job.closed',
  'job.reopened',
  // AIV-P1-207: a job's title, description or location corrected; the changed fields' names, never their text.
  'job.details_updated',
  // AIV-P1-208: a team note on a candidate for a job was added or deleted; the note id and job id, never the text.
  'candidate_note.added',
  'candidate_note.deleted',
  // AIV-P1-126: a person's verdict on an AI output; the feedback id, subject kind and id, verdict and reason code.
  'ai_feedback.recorded',
  // AIV-P1-040: the system sent an automatic reminder (its count, whether an email was queued), or flagged it quiet.
  'evidence_request.reminded',
  'evidence_request.quiet',
  // AIV-P1-042: the candidate asked, through the portal link, for what they sent to be deleted; counts, never contents.
  'evidence_request.submission_deleted',
  // AIV-P2-099: the daily purge deleted a transcript's lines past retention; the transcript id and line count, never text.
  'interview.transcript_purged',
  // AIV-P2-003: the system stored an interview's guide; the round and the number of gaps, never a question.
  'interview.guide_generated',
  // AIV-P2-090: a recruiter sent the candidate's interview invitation for the slot; the interview id only.
  'interview.invitation_sent',
  // AIV-P2-090: the candidate asked, through the signed delete-data link in an email, for their data to be deleted.
  'candidate.deletion_requested',
  // AIV-P2-013: a pack shared with a client by link, the link opened by the client, or revoked; never the token.
  // AIV-P2-014: the client sent their choices through the link. One migration for the batch (AIV-P2-013 to 015).
  'pack.shared',
  'pack.share_opened',
  'pack.share_revoked',
  'pack.client_responded',
  // AIV-P3-008: an application arrived from the candidate site's apply form, as the candidate (their record's id in this
  // workspace, never an account id); the job id and the source, never a name, link or file.
  'application.received',
  // AIV-P2-032: the hiring owner recorded a hire; the pack and job ids, the reason is the note.
  'hire.recorded',
  // AIV-P2-025: a workspace entered its own baseline for a metric; the metric key and the value, never the source text.
  'insights.baseline_changed',
  // AIV-P1-170: a person sent an evidence request again after its email was not delivered; ids and statuses only.
  'evidence_request.resent',
  // AIV-P1-225: a person's ChatGPT or Claude connection (an OAuth grant) was revoked; the grant id, the reason
  // (membership_ended) is the note.
  'connector.grant_revoked',
  // AIV-P1-227: a workspace admin turned ChatGPT and Claude (the MCP connector, ADR-021 point 2) on or off; the reason
  // is the note.
  'workspace.connector_enabled',
  'workspace.connector_disabled',
  // AIV-P1-245: a member made another of their workspaces the active one; where from (`via`: app or connector), no name.
  'workspace.switched',
  // AIV-P1-233: ChatGPT or Claude called a tool that returned candidate data, or confirmed a write made later (AIV-P1-232:
  // CVs attached in the chat) (ADR-021 point 5); the tool, the client and opaque ids or counts, never what it returned.
  'connector.tool_called',
  // AIV-P1-268: a recruiter took a shortlist back within its "Undo send" window (each link revoked, its email cancelled),
  // or the worker sent a link's one automatic reminder after its answer-by date; the pack, job and share ids only.
  'pack.share_undone',
  'pack.share_reminded',
  // AIV-P1-281: an interviewer added to a round's panel or marked not taking part; the interview and the interviewer's
  // user id (opaque), with the reason.
  'interview.interviewer_added',
  'interview.interviewer_withdrawn',
] as const;
export type Action = (typeof ACTIONS)[number];

/**
 * What a Credalent operator did, recorded in the platform audit log with no workspace (ADR-012). Adding one also needs a
 * migration for the `platform_entry_action_check` constraint (infrastructure/schema.ts).
 */
export const PLATFORM_ACTIONS = [
  'ops.console_opened',
  'ops.workspace_viewed',
  'ai_budget.changed',
  'workspace.suspended',
  'workspace.reactivated',
  'workspace.approved',
  'workspace.rejected',
  'ops.approval_mode_changed',
  // The catalogue editor (ADR-013 point 14), by the version id.
  'catalogue.draft_opened',
  'catalogue.entry_added',
  'catalogue.entry_edited',
  'catalogue.entry_retired',
  'catalogue.entry_removed',
  'catalogue.draft_discarded',
  'catalogue.eval_requested',
  'catalogue.published',
] as const;
export type PlatformAction = (typeof PLATFORM_ACTIONS)[number];

/**
 * The only keys a platform entry's `before` and `after` may hold: platform values, never a candidate field (AIV-P2-053).
 * A new platform action with other values adds its keys here.
 */
export const PLATFORM_VALUE_KEYS: readonly string[] = [
  'dailyTokenBudget',
  'status',
  'approvalRequired',
  // The catalogue editor (AIV-P2-045): version numbers, the entry kind (pack, competency), its pack key and position.
  'catalogueVersion',
  'publishedVersion',
  'revision',
  'entry',
  'packKey',
  'position',
  // AIV-P2-046: a regional hint's region key.
  'region',
  // AIV-P2-047: a job type entry's key.
  'jobTypeKey',
  // AIV-P2-049: how many entries a published catalogue version adds, edits and retires.
  'added',
  'edited',
  'retired',
];

/** Actions where a person changes an outcome, so the reason must be written down. */
export const NOTE_REQUIRED: readonly Action[] = [
  'score.changed',
  'decision.recorded',
  'ai_budget.changed',
  'evidence.contradiction_resolved',
  'evidence.level_changed',
  'application.stage_changed',
  'job.closed',
  'job.reopened',
  'hire.recorded',
  'workspace.connector_enabled',
  'workspace.connector_disabled',
];

/** `operator` is a Credalent operator acting on a workspace from the console, by identity user id (ADR-012 point 8). */
export const ACTOR_TYPES = ['user', 'system', 'candidate', 'client', 'operator'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** `system` is Credalent itself and has no id; every other actor is an opaque id from its owning module. */
export type Actor = { type: 'system' } | { type: Exclude<ActorType, 'system'>; id: string };

/** The record the entry is about, by opaque id (`{ type: 'candidate', id }`). */
export type Subject = { type: string; id: string };

/** Ids, field names, enum values and numbers only: no names, contact details or free text about a candidate. */
export type Values = Record<string, string | number | boolean | null>;

export type NewEntry = {
  action: Action;
  subject: Subject;
  note?: string;
  before?: Values;
  after?: Values;
};

/**
 * An operator's action: the operator's identity user id, the target by opaque id when there is one, the reason, and
 * the values before and after a change (ids, enum values and numbers only, as for `NewEntry`).
 */
export type NewPlatformEntry = {
  actorId: string;
  action: PlatformAction;
  subject?: Subject;
  note?: string;
  before?: Values;
  after?: Values;
};

export type PlatformEntry = {
  id: string;
  occurredAt: Date;
  actorId: string;
  action: PlatformAction;
  subject: Subject | null;
  note: string | null;
  before: Values | null;
  after: Values | null;
};

export type AuditEntry = Required<Pick<NewEntry, 'action' | 'subject'>> & {
  id: string;
  workspaceId: string;
  occurredAt: Date;
  actor: Actor;
  note: string | null;
  before: Values | null;
  after: Values | null;
  correlationId: string | null;
};

/** The console's filter for the platform audit log (AIV-P2-053); every field optional, `to` exclusive. */
export const platformEntryQuerySchema = z
  .object({
    action: z.enum(PLATFORM_ACTIONS).optional(),
    actorId: z.uuid().optional(),
    targetId: z.uuid().optional(),
    from: z.date().optional(),
    to: z.date().optional(),
    // The id of the last entry of the previous page.
    cursor: z.uuid().optional(),
    pageSize: z.number().int().min(1).max(50).default(50),
  })
  .strict();
export type PlatformEntryQuery = z.input<typeof platformEntryQuerySchema>;
export type PlatformEntryFilter = z.output<typeof platformEntryQuerySchema>;

/** One page of the platform audit log, newest first. A full page has a cursor; the page after it may be empty. */
export type PlatformEntryPage = { entries: PlatformEntry[]; nextCursor: string | null };

const MESSAGES = {
  unknown_action: 'Unknown audit action',
  note_required: 'A note is required for this action',
  personal_data: 'Audit before and after values hold ids and field names only',
} as const;

export type AuditErrorCode = keyof typeof MESSAGES;

/** A refused audit write. The message never repeats the refused value (AGENTS.md 1.2). */
export class AuditError extends Error {
  readonly code: AuditErrorCode;
  constructor(code: AuditErrorCode) {
    super(MESSAGES[code]);
    this.name = 'AuditError';
    this.code = code;
  }
}

const EMAIL = /@/;
// A whole value of 7 to 15 digits once spaces, dots, dashes and brackets are removed (E.164 length).
const PHONE = /^\+?\d{7,15}$/;

// shortcut: catches email addresses and phone numbers only, not names; keys are not checked for workspace entries; any 7-15 digit value is refused, so a plain date (2026-11-18) is too; add a zod schema per action when actions carry richer values
const looksPersonal = (value: Values[string]) =>
  typeof value === 'string' && (EMAIL.test(value) || PHONE.test(value.replace(/[\s().-]/g, '')));

/** Throws unless `entry` may be written: a known action, a note where required, no contact details in values. */
export function assertValidEntry(entry: NewEntry): void {
  if (!ACTIONS.includes(entry.action)) throw new AuditError('unknown_action');
  if (NOTE_REQUIRED.includes(entry.action) && !entry.note?.trim()) throw new AuditError('note_required');
  for (const values of [entry.before, entry.after])
    if (values && Object.values(values).some(looksPersonal)) throw new AuditError('personal_data');
}

// shortcut: a platform entry's note is the operator's free-text reason, checked for presence only, not for candidate
// fields; operators never see candidate data (ADR-012 point 7). Scan notes when the console shows them to others.
/**
 * Throws unless `entry` names a known platform action, has a note where required, and only platform keys
 * (`PLATFORM_VALUE_KEYS`) without contact details in its values.
 */
export function assertValidPlatformEntry(entry: NewPlatformEntry): void {
  if (!PLATFORM_ACTIONS.includes(entry.action)) throw new AuditError('unknown_action');
  if ((NOTE_REQUIRED as readonly string[]).includes(entry.action) && !entry.note?.trim())
    throw new AuditError('note_required');
  for (const values of [entry.before, entry.after])
    if (
      values &&
      (Object.keys(values).some((key) => !PLATFORM_VALUE_KEYS.includes(key)) ||
        Object.values(values).some(looksPersonal))
    )
      throw new AuditError('personal_data');
}
