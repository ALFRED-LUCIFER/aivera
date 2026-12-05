import type { Tx } from '@credalent/db';
import { z } from 'zod';
import {
  attachmentSchema,
  EmailError,
  senderSchema,
  TEMPLATES,
  type Attachment,
  type MessageStatus,
  type Sender,
  type TemplateData,
  type TemplateName,
} from '../domain/email.ts';

/** A rendered email; a calendar invitation also carries its file (AIV-P2-091), sealed with the bodies. */
type Rendered = { subject: string; html: string; text: string; attachments?: Attachment[] };
const attachments = z.array(attachmentSchema).max(4);

/**
 * What is sealed on the row: everything personal the worker needs to send (AIV-P0-017). An evidence request also seals
 * its two reminders (AIV-P1-040), more to come and last, and a shortlist with an answer-by date its one (AIV-P1-268),
 * rendered while the link is at hand: only the link's hash is kept anywhere else.
 */
export type SealedEmail = { to: string; replyTo: Sender; reminders?: Rendered[] } & Rendered;

export type QueueEmailInput<T extends TemplateName> = {
  template: T;
  to: string;
  data: TemplateData[T];
  /** The id of the human-confirmed action that caused the send (AGENTS.md 1.5). */
  causedBy: string;
  sender: Sender;
  /** Not sent before this time (AIV-P1-268: a shortlist's email waits out its "Undo send"). */
  notBefore?: Date;
};

export type MessageRow = {
  id: string;
  workspaceId: string;
  template: string;
  recipientHash: string;
  sealed: string;
  status: MessageStatus;
  causedBy: string;
  createdAt: Date;
};

export type QueuePorts = {
  render<T extends TemplateName>(template: T, data: TemplateData[T], sender: Sender): Promise<Rendered>;
  seal(value: SealedEmail): string;
  hash(email: string): string;
  insert(tx: Tx, row: MessageRow): Promise<void>;
  /** Writes EmailQueued.v1 to the outbox in `tx`, for the relay to send no earlier than `notBefore`. */
  publishQueued(tx: Tx, row: MessageRow, notBefore?: Date): Promise<void>;
  newId(): string;
  now(): Date;
};

const email = z.email();
const causedBy = z.uuid();

/**
 * Validates, renders and seals the email, then writes the queued row and its outbox event in the caller's
 * transaction, so nothing is sent unless the confirmed action commits. Throws EmailError before writing.
 */
export async function queueEmail<T extends TemplateName>(
  ports: QueuePorts,
  ctx: { tx: Tx; workspaceId: string },
  input: QueueEmailInput<T>,
): Promise<{ messageId: string }> {
  // SAFETY: every email is caused by a person's confirmed action; nothing contacts a candidate on its own (AGENTS.md 1.5).
  if (!causedBy.safeParse(input.causedBy).success) throw new EmailError('no_cause');
  const schema = TEMPLATES[input.template];
  if (!schema) throw new EmailError('unknown_template');
  const data = schema.safeParse(input.data);
  if (!data.success)
    throw new EmailError('invalid_data', [...new Set(data.error.issues.map((issue) => issue.path.join('.')))]);
  const sender = senderSchema.safeParse(input.sender);
  if (!sender.success || !email.safeParse(input.to).success) throw new EmailError('invalid_address');

  const rendered = await ports.render(input.template, data.data as TemplateData[T], sender.data);
  // Only calendar files, 64 KB at most (AIV-P2-091): refused before anything is written.
  if (rendered.attachments && !attachments.safeParse(rendered.attachments).success)
    throw new EmailError('invalid_data', ['attachments']);
  const request = input.template === 'evidence-request' ? (data.data as TemplateData['evidence-request']) : null;
  const shortlist = input.template === 'pack-shared' ? (data.data as TemplateData['pack-shared']) : null;
  const sentAt = ports.now();
  const reminders: Rendered[] | undefined = request
    ? [
        await ports.render('evidence-request-reminder', { ...request, sentAt, last: false }, sender.data),
        await ports.render('evidence-request-reminder', { ...request, sentAt, last: true }, sender.data),
      ]
    : shortlist?.answerBy
      ? [await ports.render('pack-reminder', { ...shortlist, answerBy: shortlist.answerBy }, sender.data)]
      : undefined;
  const row: MessageRow = {
    id: ports.newId(),
    workspaceId: ctx.workspaceId,
    template: input.template,
    recipientHash: ports.hash(input.to),
    sealed: ports.seal({ to: input.to, replyTo: sender.data, ...rendered, ...(reminders && { reminders }) }),
    status: 'queued',
    causedBy: input.causedBy,
    createdAt: sentAt,
  };
  await ports.insert(ctx.tx, row);
  await ports.publishQueued(ctx.tx, row, input.notBefore);
  return { messageId: row.id };
}

/** The email each reminder follows, and the template its reminder is logged as. */
const REMINDED = { 'evidence-request': 'evidence-request-reminder', 'pack-shared': 'pack-reminder' } as const;
export type RemindedTemplate = keyof typeof REMINDED;

export type ReminderPorts = Pick<QueuePorts, 'seal' | 'insert' | 'publishQueued' | 'newId' | 'now'> & {
  /** The latest `template` email `causedBy` queued, in the workspace. */
  findRequestEmail(
    tx: Tx,
    workspaceId: string,
    causedBy: string,
    template: RemindedTemplate,
  ): Promise<MessageRow | undefined>;
  open(sealed: string): SealedEmail;
};

/**
 * Queues an evidence request's automatic reminder (AIV-P1-040), `last` or one more to come, or a shared shortlist's one
 * (`template: 'pack-shared'`, AIV-P1-268), to the address its email went to, caused by the same action. Null, queuing
 * nothing, when that email was never queued (sending is off), was cancelled, failed or bounced (AIV-P1-170: a reminder
 * of an email that never arrived reaches no one), or was queued before reminders were sealed with it.
 */
export async function queueReminder(
  ports: ReminderPorts,
  ctx: { tx: Tx; workspaceId: string },
  input: { causedBy: string; last: boolean; template?: RemindedTemplate },
): Promise<{ messageId: string } | null> {
  const template = input.template ?? 'evidence-request';
  const original = await ports.findRequestEmail(ctx.tx, ctx.workspaceId, input.causedBy, template);
  if (!original || original.status === 'failed' || original.status === 'bounced' || original.status === 'cancelled')
    return null;
  const { to, replyTo, reminders } = ports.open(original.sealed);
  const reminder = reminders?.[input.last ? 1 : 0];
  if (!reminder) return null;
  const row: MessageRow = {
    id: ports.newId(),
    workspaceId: ctx.workspaceId,
    template: REMINDED[template],
    recipientHash: original.recipientHash,
    sealed: ports.seal({ to, replyTo, ...reminder }),
    status: 'queued',
    causedBy: input.causedBy,
    createdAt: ports.now(),
  };
  await ports.insert(ctx.tx, row);
  await ports.publishQueued(ctx.tx, row);
  return { messageId: row.id };
}

/** ACS's answer to one send: accepted with its message id, or refused for good (400, 422; see acs.ts). */
export type SendResult = { accepted: true; providerMessageId: string } | { accepted: false };

export type SendPorts = {
  find(tx: Tx, id: string): Promise<MessageRow | undefined>;
  open(sealed: string): SealedEmail;
  /** Throws when a retry may help (network, 401, 403, 404, 429, 5xx), so the worker retries the message. */
  send(id: string, email: SealedEmail): Promise<SendResult>;
  mark(tx: Tx, id: string, change: { status: MessageStatus; providerMessageId?: string; sentAt?: Date }): Promise<void>;
  logSent(row: MessageRow, status: MessageStatus): void;
  /** Writes EmailNotDelivered.v1 for the row to the outbox in `tx` (AIV-P1-170). */
  publishNotDelivered(tx: Tx, row: MessageRow, status: 'failed' | 'bounced'): Promise<void>;
  now(): Date;
};

/** The worker's handler for EmailQueued.v1: sends a queued row once and records the outcome. */
export async function sendQueued(ports: SendPorts, tx: Tx, messageId: string): Promise<void> {
  const row = await ports.find(tx, messageId);
  if (!row || row.status !== 'queued') return;
  const result = await ports.send(row.id, ports.open(row.sealed));
  const status: MessageStatus = result.accepted ? 'sent' : 'failed';
  await ports.mark(
    tx,
    row.id,
    result.accepted ? { status, providerMessageId: result.providerMessageId, sentAt: ports.now() } : { status },
  );
  // With the row's move, so the module that caused it learns it was never delivered (AIV-P1-170).
  if (!result.accepted) await ports.publishNotDelivered(tx, row, 'failed');
  ports.logSent(row, status);
}
