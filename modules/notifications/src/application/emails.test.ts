import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@credalent/db';
import { queueReminder, type MessageRow, type ReminderPorts, type SealedEmail } from './emails.ts';

// AIV-P1-040: which reminder is queued, and when none is. The SQL and the outbox are proven in
// tests/integration/src/evidence-follow-ups.test.ts. Synthetic cast only.
const replyTo = { name: 'Alex Recruiter', shortName: 'Alex', email: 'alex@example.com', workspace: 'Demo hiring' };
const body = (subject: string) => ({ subject, html: `<p>${subject}</p>`, text: subject });
const sealed: SealedEmail = {
  to: 'sara.al.qahtani@example.com',
  replyTo,
  ...body('request'),
  reminders: [body('one more'), body('last')],
};
const original: MessageRow = {
  id: 'm1',
  workspaceId: 'w1',
  template: 'evidence-request',
  recipientHash: 'hash',
  sealed: 'sealed',
  status: 'sent',
  causedBy: 'r1',
  createdAt: new Date('2026-11-10T09:00:00.000Z'),
};
const ctx = { tx: {} as Tx, workspaceId: 'w1' };

const ports = (row: MessageRow | undefined, open: SealedEmail = sealed) =>
  ({
    findRequestEmail: vi.fn(async () => row),
    open: () => open,
    seal: vi.fn((value: SealedEmail) => JSON.stringify(value)),
    insert: vi.fn(async () => undefined),
    publishQueued: vi.fn(async () => undefined),
    newId: () => 'm2',
    now: () => new Date('2026-11-12T09:00:00.000Z'),
  }) satisfies ReminderPorts;

describe('queueReminder', () => {
  it('queues the chosen reminder to the same recipient, caused by the same request', async () => {
    const p = ports(original);
    expect(await queueReminder(p, ctx, { causedBy: 'r1', last: true })).toEqual({ messageId: 'm2' });
    expect(p.seal).toHaveBeenCalledWith({ to: sealed.to, replyTo, ...body('last') });
    expect(p.insert).toHaveBeenCalledWith(
      ctx.tx,
      expect.objectContaining({ template: 'evidence-request-reminder', recipientHash: 'hash', causedBy: 'r1' }),
    );
    expect(p.publishQueued).toHaveBeenCalledOnce();
    await queueReminder(p, ctx, { causedBy: 'r1', last: false });
    expect(p.seal).toHaveBeenLastCalledWith({ to: sealed.to, replyTo, ...body('one more') });
  });

  it.each([
    ['no request email', undefined, sealed],
    ['a failed one', { ...original, status: 'failed' as const }, sealed],
    ['a bounced one', { ...original, status: 'bounced' as const }, sealed],
    ['one queued before reminders were sealed with it', original, { ...sealed, reminders: undefined }],
  ])('queues nothing for %s', async (_case, row, open) => {
    const { reminders: _r, ...plain } = open;
    const p = ports(row, open.reminders ? open : plain);
    expect(await queueReminder(p, ctx, { causedBy: 'r1', last: false })).toBeNull();
    expect(p.insert).not.toHaveBeenCalled();
  });
});
