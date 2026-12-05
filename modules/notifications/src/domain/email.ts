import { z } from 'zod';

// Pure rules of the notifications module (AIV-P0-017): which templates exist, what data each needs, and the send log's
// states. No I/O here.

/**
 * The signed "Ask us to delete your data" link every candidate email carries (AIV-P2-090, AGENTS.md 1.9):
 * `<origin>/l/delete/<token>`, an opaque signed token only. http only for a local or end-to-end origin.
 */
const deleteUrl = z.url({ protocol: /^https?$/ });

/** The evidence request a recruiter confirmed (EEvidence artboard). Every field is shown to the candidate only. */
export const evidenceRequestData = z.strictObject({
  jobTitle: z.string().min(1),
  /** The message exactly as the recruiter confirmed it in the preview (AIV-P1-039): the candidate sees only this. */
  message: z.string().trim().min(1).max(5000),
  /** The candidate's upload page: an opaque token only (AGENTS.md 1.2). http only for a local or end-to-end origin. */
  link: z.url({ protocol: /^https?$/ }),
  deleteUrl,
});
export type EvidenceRequestData = z.infer<typeof evidenceRequestData>;

/**
 * An automatic reminder of an evidence request (EEvRemind artboard, AIV-P1-040): the request's own data, when it was
 * sent, and whether it is the last reminder. Rendered with the request, while its link is at hand (only its hash is
 * stored), and queued later by `queueReminder`.
 */
export const evidenceRequestReminderData = evidenceRequestData.extend({ sentAt: z.date(), last: z.boolean() });
export type EvidenceRequestReminderData = z.infer<typeof evidenceRequestReminderData>;

/** The recruiter an email is sent for: named in it, and its replies go to their work email. */
export const senderSchema = z.strictObject({
  name: z.string().min(1),
  /** "Questions? Reply to this email and it goes to {shortName}." */
  shortName: z.string().min(1),
  email: z.email(),
  workspace: z.string().min(1),
});
export type Sender = z.infer<typeof senderSchema>;

/** An invitation to join a workspace (EInvite and ERoles artboards, AIV-P1-003). Sent to a member, never a candidate. */
export const memberInvitationData = z.strictObject({
  role: z.enum(['admin', 'recruiter', 'hiring_owner', 'interviewer']),
  /** Hiring owners and interviewers: the jobs they are invited to, already named; null for the whole workspace. */
  scope: z.string().min(1).nullable(),
  expiresAt: z.date(),
  /** The accept page: an opaque workspace id and a random token in the query string only (AGENTS.md 1.2). http only
   * for a local or end-to-end origin; deployed origins are https (AUTH_URL). */
  link: z.url({ protocol: /^https?$/ }),
});
export type MemberInvitationData = z.infer<typeof memberInvitationData>;

/** A member's link into the app (a job's rubric page): opaque ids only. http only for a local or end-to-end origin. */
const appLink = z.url({ protocol: /^https?$/ });
const rubricVersion = { jobTitle: z.string().min(1), version: z.int().min(1), link: appLink };

/** A rubric version sent for the hiring owner's approval (ERubric artboard, AIV-P1-014). Sent to a member. */
export const rubricApprovalData = z.strictObject({
  ...rubricVersion,
  competencies: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        weightPercent: z.int().min(1).max(100),
        levelNeeded: z.int().min(1).max(5),
      }),
    )
    .min(1),
  /** What changed since the approved version it would replace; null when none is approved yet or nothing is noted. */
  changes: z.strictObject({ since: z.int().min(1), note: z.string().min(1) }).nullable(),
});
export type RubricApprovalData = z.infer<typeof rubricApprovalData>;

/** The hiring owner approved the version the recruiter sent (EApproved artboard, AIV-P1-014). */
export const rubricApprovedData = z.strictObject({ ...rubricVersion, approvedAt: z.date() });
export type RubricApprovedData = z.infer<typeof rubricApprovedData>;

/** The hiring owner returned the version with a note (EReturned artboard, AIV-P1-014). */
export const rubricReturnedData = z.strictObject({
  ...rubricVersion,
  note: z.string().min(1).max(1000),
  /** Whether an earlier approved version stays in force. */
  inForce: z.boolean(),
});
export type RubricReturnedData = z.infer<typeof rubricReturnedData>;

/**
 * How long an interview is, for the invitation's "About 45 minutes" and the interviewer's calendar file (AIV-P2-090,
 * AIV-P2-091).
 * shortcut: fixed 45-minute length, until rounds carry a length.
 */
export const INTERVIEW_MINUTES = 45;

/**
 * The candidate's invitation to an interview at the slot the recruiter picked (Message artboard, Round 2 invitation
 * draft; AIV-P2-090). The candidate does not choose a time: replies go to the recruiter.
 */
export const interviewInvitationData = z.strictObject({
  jobTitle: z.string().min(1),
  /** "Dear Sara,"; null when the person has no name yet ("Hello,"). */
  firstName: z.string().min(1).nullable(),
  round: z.int().min(1),
  /** The plan's name for the round; null reads "Round N". */
  roundName: z.string().min(1).nullable(),
  interviewer: z.string().min(1),
  scheduledAt: z.date(),
  competencies: z.array(z.string().min(1)).max(50),
  deleteUrl,
});
export type InterviewInvitationData = z.infer<typeof interviewInvitationData>;

/**
 * The interviewer's email when a recruiter confirms an interview time (EScore member pattern; AIV-P2-091): the job,
 * round, time and the scorecard link only, never the candidate (the scorecard page shows them after sign-in). Its
 * calendar file is built from the same data.
 */
export const interviewScheduledData = z.strictObject({
  /** `interviewId` names the calendar event (`UID:<interviewId>@credalent`), the same across reschedules. */
  interviewId: z.uuid(),
  jobTitle: z.string().min(1),
  round: z.int().min(1),
  roundName: z.string().min(1).nullable(),
  scheduledAt: z.date(),
  /** When the time was confirmed: the calendar file's DTSTAMP. */
  bookedAt: z.date(),
  /** The scorecard page, `<origin>/app/interviews/<interviewId>`: an opaque id only. */
  link: appLink,
  /** The calendar file's SEQUENCE: 0 first, one more on each reschedule, so calendars update the event. */
  sequence: z.int().min(0),
});
export type InterviewScheduledData = z.infer<typeof interviewScheduledData>;

/** The most an attachment may hold, in bytes (AIV-P2-091). */
export const ATTACHMENT_MAX_BYTES = 64 * 1024;

/**
 * A file a template renders beside its bodies, sealed on the row with them. Only calendar files (AIV-P2-091): any other
 * type, or more than 64 KB, is refused before anything is written.
 */
export const attachmentSchema = z.strictObject({
  name: z.string().regex(/^[\w.-]{1,64}$/),
  contentType: z.enum(['text/calendar']),
  content: z.string().refine((text) => new TextEncoder().encode(text).length <= ATTACHMENT_MAX_BYTES),
});
export type Attachment = z.infer<typeof attachmentSchema>;

/**
 * A decision pack shared with a client (EPack artboard, AIV-P2-013), from the recruiter who shared it. Counts and the
 * job title only: no candidate's name, evidence or score leaves in the email; they stay behind the link.
 */
export const packSharedData = z.strictObject({
  jobTitle: z.string().min(1),
  count: z.int().min(1),
  /** The competencies of the pack's rubric version; 0 when the job's approved version has moved on. */
  competencies: z.int().min(0),
  expiresAt: z.date(),
  /** The client shortlist page: an opaque token in the path only. http only for a local or end-to-end origin. */
  link: z.url({ protocol: /^https?$/ }),
  /**
   * The day the recruiter asked for an answer by (AIV-P1-268), in the workspace's calendar. With it, the one automatic
   * reminder is rendered and sealed with this email, while its link is at hand (as an evidence request's are).
   */
  answerBy: z.iso.date().optional(),
});
export type PackSharedData = z.infer<typeof packSharedData>;

/** The one automatic reminder of a shared shortlist with no answer by its date (AIV-P1-268): the job and link only. */
export const packReminderData = packSharedData.extend({ answerBy: z.iso.date() });
export type PackReminderData = z.infer<typeof packReminderData>;

/**
 * A client sent their choices on a shared decision pack (AIV-P2-015), to the recruiter who shared it, from the client.
 * The job and the client's name only: no choice, feedback or candidate evidence leaves in the email.
 */
export const clientRespondedData = z.strictObject({
  jobTitle: z.string().min(1),
  client: z.string().min(1),
  /** The pack's page in the app: opaque ids only. http only for a local or end-to-end origin. */
  link: appLink,
});
export type ClientRespondedData = z.infer<typeof clientRespondedData>;

/** An operator approved the workspace its creator signed up (AIV-P2-039): the link opens the app. Sent to a recruiter. */
export const workspaceApprovedData = z.strictObject({ link: appLink });
export type WorkspaceApprovedData = z.infer<typeof workspaceApprovedData>;

/**
 * An operator did not approve it, with their reason: 10 to 500 characters, as the console requires (MIN_REASON_LENGTH
 * in modules/workspaces/src/domain/workspace.ts; the cap in apps/web features/ops/domain/workspaces.ts).
 */
export const workspaceRejectedData = z.strictObject({ reason: z.string().trim().min(10).max(500) });
export type WorkspaceRejectedData = z.infer<typeof workspaceRejectedData>;

/** Each template's data schema. A later ticket adds its template here and in infrastructure/templates. */
export const TEMPLATES = {
  'evidence-request': evidenceRequestData,
  'evidence-request-reminder': evidenceRequestReminderData,
  'interview-invitation': interviewInvitationData,
  'interview-scheduled': interviewScheduledData,
  'member-invitation': memberInvitationData,
  'rubric-approval': rubricApprovalData,
  'rubric-approved': rubricApprovedData,
  'rubric-returned': rubricReturnedData,
  'pack-shared': packSharedData,
  'pack-reminder': packReminderData,
  'client-responded': clientRespondedData,
  'workspace-approved': workspaceApprovedData,
  'workspace-rejected': workspaceRejectedData,
} as const;
export type TemplateName = keyof typeof TEMPLATES;
export type TemplateData = { [T in TemplateName]: z.infer<(typeof TEMPLATES)[T]> };

/** `cancelled`: taken back before it was sent, by the action that queued it (a shortlist's "Undo send", AIV-P1-268). */
export const MESSAGE_STATUSES = ['queued', 'sent', 'failed', 'bounced', 'cancelled'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/**
 * ACS delivery report status -> the send log's status; undefined leaves the row as it is (Delivered, Expanded). A
 * suppressed address bounced before; quarantine and spam filtering are failures the recruiter should see.
 */
export function statusForDelivery(deliveryStatus: string): 'failed' | 'bounced' | undefined {
  if (deliveryStatus === 'Bounced' || deliveryStatus === 'Suppressed') return 'bounced';
  if (deliveryStatus === 'Failed' || deliveryStatus === 'Quarantined' || deliveryStatus === 'FilteredSpam')
    return 'failed';
  return undefined;
}

export type EmailErrorCode = 'no_cause' | 'invalid_data' | 'unknown_template' | 'invalid_address';

const MESSAGES: Record<EmailErrorCode, string> = {
  no_cause: 'Every email needs the action that caused it',
  invalid_data: 'The template data is missing or invalid',
  unknown_template: 'There is no such email template',
  invalid_address: 'The recipient or reply-to address is not valid',
};

/** Refused before anything is written. `fields` names the template fields at fault, never their values. */
export class EmailError extends Error {
  override name = 'EmailError';
  readonly code: EmailErrorCode;
  readonly fields: string[];
  constructor(code: EmailErrorCode, fields: string[] = []) {
    super(fields.length ? `${MESSAGES[code]}: ${fields.join(', ')}` : MESSAGES[code]);
    this.code = code;
    this.fields = fields;
  }
}
