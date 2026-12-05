// The only public surface of @credalent/notifications (ADR-002): the one place that sends email.
import type { Tx } from '@credalent/db';
import type { EventDefinition } from '@credalent/db/outbox';
import { z } from 'zod';
import type { QueueEmailInput, RemindedTemplate } from '../application/emails.ts';
import { TEMPLATES, type TemplateName } from '../domain/email.ts';

export { EmailError, INTERVIEW_MINUTES } from '../domain/email.ts';
export type { EmailErrorCode, MessageStatus, Sender, TemplateData, TemplateName } from '../domain/email.ts';
export type { QueueEmailInput, RemindedTemplate } from '../application/emails.ts';

/** Written with the queued row and sent to the `notifications` queue; the worker sends the email. Ids only. */
export const EmailQueuedV1 = {
  type: 'EmailQueued.v1',
  payload: z.strictObject({ messageId: z.uuid() }),
} satisfies EventDefinition<{ messageId: string }>;

/**
 * An email that never reached its recipient (AIV-P1-170): written to `notifications.outbox` in the transaction that marks
 * its row `failed` (ACS refused it for good) or `bounced`/`failed` (a delivery report). Opaque ids and fixed enums only:
 * never an address, a subject or the provider's text (AGENTS.md 1.2). `causedBy` is the action that queued it, so the
 * module that caused it can say so on its own record.
 */
export const EmailNotDeliveredV1 = {
  type: 'EmailNotDelivered.v1',
  payload: z.strictObject({
    messageId: z.uuid(),
    causedBy: z.uuid(),
    template: z.enum(Object.keys(TEMPLATES) as [TemplateName, ...TemplateName[]]),
    status: z.enum(['failed', 'bounced']),
  }),
} satisfies EventDefinition<EmailNotDelivered>;
export type EmailNotDelivered = {
  messageId: string;
  causedBy: string;
  template: TemplateName;
  status: 'failed' | 'bounced';
};

export interface NotificationsContract {
  /**
   * Queues an email in the caller's workspace transaction (a module's confirmed action): validates `data` against
   * the template's schema, renders it, seals the addresses and bodies on a `notifications.message` row and writes
   * EmailQueued.v1. Replies go to `sender.email`. Throws `EmailError` (`no_cause`, `invalid_data` naming the fields,
   * `unknown_template`, `invalid_address`) before writing anything.
   */
  queueEmail<T extends TemplateName>(
    ctx: { tx: Tx; workspaceId: string },
    input: QueueEmailInput<T>,
  ): Promise<{ messageId: string }>;
  /**
   * The signed "Ask us to delete your data" link for a candidate's email (AIV-P2-090): `<origin>/l/delete/<token>`,
   * the token an HMAC over the opaque workspace and candidate ids. Pass it as the template's `deleteUrl`.
   */
  deleteUrl(workspaceId: string, candidateId: string): string;
  /**
   * Takes back every email `causedBy` queued that has not left yet (AIV-P1-268, a shortlist's "Undo send"), in the
   * caller's transaction: each is marked `cancelled` and the worker never sends it. False, cancelling nothing, when one
   * of them was already sent, so the caller can refuse the undo.
   */
  cancelQueued(ctx: { tx: Tx; workspaceId: string }, causedBy: string): Promise<boolean>;
}

/**
 * The worker's evidence-request reminders (AIV-P1-040) and shortlist reminders (`template: 'pack-shared'`, AIV-P1-268), built by `createReminderQueue` in the composition: queues the
 * reminder sealed with the request's email (AIV-P1-039) in the caller's workspace transaction, to the address that
 * email went to. Null, queuing nothing, when that email was never queued, failed or bounced, or predates reminders.
 */
export interface ReminderQueue {
  queueReminder(
    ctx: { tx: Tx; workspaceId: string },
    input: { causedBy: string; last: boolean; template?: RemindedTemplate },
  ): Promise<{ messageId: string } | null>;
}
