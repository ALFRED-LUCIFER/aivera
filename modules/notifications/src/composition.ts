// Builds the notifications module for an app (ADR-002: only apps and tests import this).
import type { Db, Tx } from '@credalent/db';
import type { Handler } from '@credalent/db/consumer';
import { enqueue } from '@credalent/db/outbox';
import { uuidv7 } from '@credalent/db/uuidv7';
import { defaultLocale, defaultTimeZone } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { and, desc, eq } from 'drizzle-orm';
import {
  queueEmail,
  queueReminder,
  sendQueued,
  type MessageRow,
  type QueuePorts,
  type SealedEmail,
} from './application/emails.ts';
import {
  EmailNotDeliveredV1,
  EmailQueuedV1,
  type EmailNotDelivered,
  type NotificationsContract,
  type ReminderQueue,
} from './contracts/index.ts';
import { createAcsSender, type AcsConfig } from './infrastructure/acs.ts';
import { createDeleteLinks } from './infrastructure/deleteLink.ts';
import { applyDeliveryReport, parseEventGrid, type NotDeliveredRow } from './infrastructure/deliveryReport.ts';
import { inbox, message, outbox } from './infrastructure/schema.ts';
import { createSealer } from './infrastructure/seal.ts';

export { ReportTooEarly } from './infrastructure/deliveryReport.ts';
/** The public delete-data page's check of a link's token (AIV-P2-090): the ids it was signed for, or null. */
export { createDeleteLinks, type DeleteLinks } from './infrastructure/deleteLink.ts';

/** The queue EmailQueued.v1 goes to (infra/modules/messaging.bicep). */
export const NOTIFICATIONS_QUEUE = 'notifications';

const insert: QueuePorts['insert'] = async (tx, row) => void (await tx.insert(message).values(row));
const publishQueued: QueuePorts['publishQueued'] = (tx, row, notBefore) =>
  enqueue(tx, outbox, EmailQueuedV1, {
    workspaceId: row.workspaceId,
    payload: { messageId: row.id },
    dedupeKey: `email:${row.id}`,
    occurredAt: row.createdAt,
    ...(notBefore && { notBefore }),
  });

/** `cancelQueued`: the rows are locked first, so a send in progress (which locks its row) finishes before this reads. */
async function cancelQueued(ctx: { tx: Tx; workspaceId: string }, causedBy: string): Promise<boolean> {
  const mine = and(eq(message.workspaceId, ctx.workspaceId), eq(message.causedBy, causedBy));
  const rows = await ctx.tx.select({ status: message.status }).from(message).where(mine).for('update');
  if (rows.some((r) => r.status === 'sent' || r.status === 'bounced')) return false;
  await ctx.tx
    .update(message)
    .set({ status: 'cancelled' })
    .where(and(mine, eq(message.status, 'queued')));
  return true;
}

/** EmailNotDelivered.v1 for a row just marked failed or bounced, in that transaction; once per message (AIV-P1-170). */
const publishNotDelivered = (now: () => Date) => (tx: Tx, row: NotDeliveredRow, status: 'failed' | 'bounced') =>
  enqueue(tx, outbox, EmailNotDeliveredV1, {
    workspaceId: row.workspaceId,
    payload: {
      messageId: row.id,
      causedBy: row.causedBy,
      template: row.template as EmailNotDelivered['template'],
      status,
    },
    dedupeKey: `not-delivered:${row.id}`,
    occurredAt: now(),
  });

/**
 * Where emails are queued (the web app, within a confirmed action's transaction). `encryptionKey` is the Key Vault
 * secret notifications-encryption-key (base64, 32 bytes); `origin` the web app's public URL; `synthetic` adds the
 * development band. `now` is the injected clock (AGENTS.md 3.9).
 */
export function createNotifications(config: {
  encryptionKey: string;
  origin: string;
  synthetic: boolean;
  now?: () => Date;
}): NotificationsContract {
  const sealer = createSealer(config.encryptionKey);
  const deleteLinks = createDeleteLinks(config.encryptionKey);
  const now = config.now ?? (() => new Date());
  return {
    deleteUrl: (workspaceId, candidateId) => `${config.origin}/l/delete/${deleteLinks.token(workspaceId, candidateId)}`,
    cancelQueued,
    queueEmail: (ctx, input) =>
      queueEmail(
        {
          // Loaded on first use: React Email templates are JSX, which the worker (plain node) never needs.
          render: async (template, data, sender) => {
            const { renderEmail } = await import('./infrastructure/templates/render.ts');
            return renderEmail(template, data, {
              locale: defaultLocale,
              timeZone: defaultTimeZone,
              origin: config.origin,
              synthetic: config.synthetic,
              sender,
            });
          },
          seal: (value) => sealer.seal(value),
          hash: (email) => sealer.hash(email),
          insert,
          publishQueued,
          newId: uuidv7,
          now,
        },
        ctx,
        input,
      ),
  };
}

/** The worker's evidence-request reminders (AIV-P1-040): sealed with the request's email, so nothing is rendered here. */
export function createReminderQueue(config: { encryptionKey: string; now?: () => Date }): ReminderQueue {
  const sealer = createSealer(config.encryptionKey);
  const now = config.now ?? (() => new Date());
  return {
    queueReminder: (ctx, input) =>
      queueReminder(
        {
          findRequestEmail: async (tx, workspaceId, causedBy, template) =>
            (
              await tx
                .select()
                .from(message)
                .where(
                  and(
                    eq(message.workspaceId, workspaceId),
                    eq(message.causedBy, causedBy),
                    eq(message.template, template),
                  ),
                )
                .orderBy(desc(message.createdAt))
                .limit(1)
            )[0] as MessageRow | undefined,
          open: (sealed) => sealer.open<SealedEmail>(sealed),
          seal: (value) => sealer.seal(value),
          insert,
          publishQueued,
          newId: uuidv7,
          now,
        },
        ctx,
        input,
      ),
  };
}

/** The worker's handler for EmailQueued.v1 on the notifications queue: sends through ACS and records the outcome. */
export function createEmailHandler(config: {
  encryptionKey: string;
  acs: AcsConfig;
  now?: () => Date;
}): Handler<{ messageId: string }> {
  const sealer = createSealer(config.encryptionKey);
  const send = createAcsSender(config.acs);
  const now = config.now ?? (() => new Date());
  return {
    event: EmailQueuedV1,
    inbox,
    consumer: 'notifications.send',
    handle: (tx, { messageId }) =>
      sendQueued(
        {
          // Locked: an "Undo send" (cancelQueued) waits for a send in progress, then finds it sent.
          find: async (t, id) =>
            (await t.select().from(message).where(eq(message.id, id)).for('update'))[0] as MessageRow | undefined,
          open: (sealed) => sealer.open<SealedEmail>(sealed),
          send,
          mark: async (t, id, change) => void (await t.update(message).set(change).where(eq(message.id, id))),
          // The recipient appears only as its HMAC (AGENTS.md 1.2).
          logSent: (row, status) =>
            log.info(
              {
                'notification.id': row.id,
                'notification.template': row.template,
                'notifications.recipient_hash': row.recipientHash,
              },
              status === 'sent' ? 'email sent' : 'email refused by ACS',
            ),
          publishNotDelivered: publishNotDelivered(now),
          now,
        },
        tx,
        messageId,
      ),
  };
}

/**
 * The web app's Event Grid webhook (apps/web/src/app/api/webhooks/acs-email): answers the handshake, or applies each
 * delivery report in its own transaction. Throws ZodError on a body that is not Event Grid's, and ReportTooEarly when
 * a report names no row yet (the route answers 503, so Event Grid retries).
 */
export async function handleEventGrid(
  db: Db,
  body: unknown,
  now: () => Date = () => new Date(),
): Promise<{ validationResponse: string } | { updated: number }> {
  const parsed = parseEventGrid(body);
  if ('validationResponse' in parsed) return parsed;
  let updated = 0;
  for (const report of parsed.reports)
    updated += await db.transaction((tx) => applyDeliveryReport(tx, report, publishNotDelivered(now)));
  return { updated };
}
