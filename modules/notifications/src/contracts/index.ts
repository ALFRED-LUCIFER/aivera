// The only public surface of @credalent/notifications (ADR-002): the one place that sends email.
import type { Tx } from '@credalent/db';
import type { EventDefinition } from '@credalent/db/outbox';
import { z } from 'zod';
import type { QueueEmailInput } from '../application/emails.ts';
import type { TemplateName } from '../domain/email.ts';

export { EmailError, INTERVIEW_MINUTES } from '../domain/email.ts';
export type { EmailErrorCode, MessageStatus, Sender, TemplateData, TemplateName } from '../domain/email.ts';
export type { QueueEmailInput } from '../application/emails.ts';

/** Written with the queued row and sent to the `notifications` queue; the worker sends the email. Ids only. */
export const EmailQueuedV1 = {
  type: 'EmailQueued.v1',
  payload: z.strictObject({ messageId: z.uuid() }),
} satisfies EventDefinition<{ messageId: string }>;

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
}

/**
 * The worker's evidence-request reminders (AIV-P1-040), built by `createReminderQueue` in the composition: queues the
 * reminder sealed with the request's email (AIV-P1-039) in the caller's workspace transaction, to the address that
 * email went to. Null, queuing nothing, when that email was never queued, failed or bounced, or predates reminders.
 */
export interface ReminderQueue {
  queueReminder(
    ctx: { tx: Tx; workspaceId: string },
    input: { causedBy: string; last: boolean },
  ): Promise<{ messageId: string } | null>;
}
