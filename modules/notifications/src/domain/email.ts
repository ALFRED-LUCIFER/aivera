import { z } from 'zod';

// Pure rules of the notifications module (AIV-P0-017): which templates exist, what data each needs, and the send log's
// states. No I/O here.

/** The evidence request a recruiter confirmed (EEvidence artboard). Every field is shown to the candidate only. */
export const evidenceRequestData = z.strictObject({
  jobTitle: z.string().min(1),
  /** The message exactly as the recruiter confirmed it in the preview (AIV-P1-039): the candidate sees only this. */
  message: z.string().trim().min(1).max(5000),
  /** The candidate's upload page: an opaque token only (AGENTS.md 1.2). http only for a local or end-to-end origin. */
  link: z.url({ protocol: /^https?$/ }),
  /** The signed "Ask us to delete your data" link. */
  // shortcut: optional until the signed delete-data link exists (AIV-P2-090, #660); until then the candidate replies to
  // the recruiter to ask, and the footer leaves the link out. Make it required when that link is built.
  deleteUrl: z.url({ protocol: /^https$/ }).optional(),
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
});
export type PackSharedData = z.infer<typeof packSharedData>;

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

/** Each template's data schema. A later ticket adds its template here and in infrastructure/templates. */
export const TEMPLATES = {
  'evidence-request': evidenceRequestData,
  'evidence-request-reminder': evidenceRequestReminderData,
  'member-invitation': memberInvitationData,
  'rubric-approval': rubricApprovalData,
  'rubric-approved': rubricApprovedData,
  'rubric-returned': rubricReturnedData,
  'pack-shared': packSharedData,
  'client-responded': clientRespondedData,
} as const;
export type TemplateName = keyof typeof TEMPLATES;
export type TemplateData = { [T in TemplateName]: z.infer<(typeof TEMPLATES)[T]> };

export const MESSAGE_STATUSES = ['queued', 'sent', 'failed', 'bounced'] as const;
export type MessageStatus = (typeof MESSAGE_STATUSES)[number];

/**
 * ACS delivery report status -> the send log's status; undefined leaves the row as it is (Delivered, Expanded). A
 * suppressed address bounced before; quarantine and spam filtering are failures the recruiter should see.
 */
export function statusForDelivery(deliveryStatus: string): MessageStatus | undefined {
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
