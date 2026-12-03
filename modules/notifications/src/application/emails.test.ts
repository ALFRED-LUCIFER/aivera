import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@credalent/db';
import { LISTED } from '@credalent/observability';
import { EmailError, TEMPLATES } from '../domain/email.ts';
import {
  queueEmail,
  queueReminder,
  type MessageRow,
  type QueuePorts,
  type ReminderPorts,
  type SealedEmail,
} from './emails.ts';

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

const queuePorts = (attachment: { name: string; contentType: string; content: string }) =>
  ({
    render: vi.fn(async () => ({ ...body('booked'), attachments: [attachment] })),
    seal: vi.fn(() => 'sealed'),
    hash: () => 'hash',
    insert: vi.fn(async () => {}),
    publishQueued: vi.fn(async () => {}),
    newId: () => 'm3',
    now: () => new Date('2026-11-28T09:15:00Z'),
  }) as unknown as QueuePorts & { insert: ReturnType<typeof vi.fn>; seal: ReturnType<typeof vi.fn> };

// AIV-P2-091: only calendar attachments, 64 KB at most, are sealed; anything else is refused before a write.
describe('queueEmail with an attachment', () => {
  const ID = '0190d4a2-0000-7000-9000-000000000060';
  const input = {
    template: 'interview-scheduled' as const,
    to: 'hassan.barakat@example.com',
    causedBy: '0190d4a2-0000-7000-8000-0000000000c1',
    sender: replyTo,
    data: {
      interviewId: ID,
      jobTitle: 'Senior AI Engineer',
      round: 2,
      roundName: null,
      scheduledAt: new Date('2026-12-03T07:00:00Z'),
      bookedAt: new Date('2026-11-28T09:15:00Z'),
      link: `https://credalent.example/app/interviews/${ID}`,
      sequence: 0,
    },
  };
  it('seals a calendar file with the bodies', async () => {
    const ics = { name: 'interview.ics', contentType: 'text/calendar', content: 'BEGIN:VCALENDAR\r\n' };
    const p = queuePorts(ics);
    expect(await queueEmail(p, ctx, input)).toEqual({ messageId: 'm3' });
    expect(p.seal).toHaveBeenCalledWith(expect.objectContaining({ attachments: [ics] }));
  });

  it.each([
    ['a PDF', { name: 'cv.pdf', contentType: 'application/pdf', content: '%PDF-1.7' }],
    ['a file over 64 KB', { name: 'interview.ics', contentType: 'text/calendar', content: 'x'.repeat(64 * 1024 + 1) }],
  ])('refuses %s with "The template data is missing or invalid", writing nothing', async (_case, attachment) => {
    const p = queuePorts(attachment);
    const refused = queueEmail(p, ctx, input);
    await expect(refused).rejects.toThrow(EmailError);
    await expect(refused).rejects.toThrow('The template data is missing or invalid: attachments');
    expect(p.insert).not.toHaveBeenCalled();
  });
});

describe('the send log (AIV-P2-091)', () => {
  it('every template name is on the telemetry allowlist, so a send logs its template, not "[redacted]"', () => {
    expect(LISTED['notification.template'].toSorted()).toEqual(Object.keys(TEMPLATES).toSorted());
  });
});
