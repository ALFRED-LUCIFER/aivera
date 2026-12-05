import { describe, expect, it, vi } from 'vitest';
import type { Tx } from '@credalent/db';
import { LISTED } from '@credalent/observability';
import { EmailError, TEMPLATES } from '../domain/email.ts';
import { EmailNotDeliveredV1 } from '../contracts/index.ts';
import {
  queueEmail,
  queueReminder,
  sendQueued,
  type SendPorts,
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
    ['a cancelled one (AIV-P1-268, "Undo send")', { ...original, status: 'cancelled' as const }, sealed],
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
// AIV-P1-268: a shortlist with an answer-by day seals its one reminder; the sweep queues it as `pack-reminder`.
describe('a shortlist reminder', () => {
  it('queues the sealed reminder of the pack-shared email, logged as pack-reminder', async () => {
    const p = ports({ ...original, template: 'pack-shared' }, { ...sealed, reminders: [body('answer due')] });
    expect(await queueReminder(p, ctx, { causedBy: 'r1', last: false, template: 'pack-shared' })).toEqual({
      messageId: 'm2',
    });
    expect(p.findRequestEmail).toHaveBeenCalledWith(ctx.tx, 'w1', 'r1', 'pack-shared');
    expect(p.seal).toHaveBeenCalledWith({ to: sealed.to, replyTo, ...body('answer due') });
    expect(p.insert).toHaveBeenCalledWith(ctx.tx, expect.objectContaining({ template: 'pack-reminder' }));
  });

  it('a shortlist sent with an answer-by day is queued not before its "Undo send" ends, with the reminder sealed', async () => {
    const render = vi.fn(async (template: string) => body(template));
    const p = {
      render,
      seal: vi.fn((value: SealedEmail) => JSON.stringify(value)),
      hash: () => 'hash',
      insert: vi.fn(async () => undefined),
      publishQueued: vi.fn(async () => undefined),
      newId: () => 'm4',
      now: () => new Date('2026-12-05T07:20:00.000Z'),
    } as unknown as QueuePorts & { seal: ReturnType<typeof vi.fn>; publishQueued: ReturnType<typeof vi.fn> };
    const notBefore = new Date('2026-12-05T07:20:30.000Z');
    await queueEmail(p, ctx, {
      template: 'pack-shared',
      to: 'huda@example.com',
      causedBy: '0190d4a2-0000-7000-9000-000000000068',
      sender: replyTo,
      notBefore,
      data: {
        jobTitle: 'QA Automation Engineer',
        count: 3,
        competencies: 11,
        expiresAt: new Date('2026-12-19T07:20:00.000Z'),
        link: 'https://credalent.example/share/token',
        answerBy: '2026-12-08',
      },
    });
    expect(render.mock.calls.map(([template]) => template)).toEqual(['pack-shared', 'pack-reminder']);
    expect(p.seal).toHaveBeenCalledWith(expect.objectContaining({ reminders: [body('pack-reminder')] }));
    expect(p.publishQueued).toHaveBeenCalledWith(ctx.tx, expect.objectContaining({ id: 'm4' }), notBefore);
  });
});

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

// AIV-P1-170: an email ACS refuses for good is marked failed and reported, in the same transaction, with ids only.
const sendPorts = (accepted: boolean) =>
  ({
    find: async () => ({ ...original, status: 'queued' as const }),
    open: () => sealed,
    send: async () =>
      accepted ? { accepted: true as const, providerMessageId: 'acs-1' } : { accepted: false as const },
    mark: vi.fn(async () => undefined),
    logSent: vi.fn(),
    publishNotDelivered: vi.fn(async () => undefined),
    now: () => new Date('2026-11-12T09:00:00.000Z'),
  }) satisfies SendPorts;

describe('an email taken back (AIV-P1-268)', () => {
  it('a cancelled row is never sent', async () => {
    const send = vi.fn();
    await sendQueued(
      { ...sendPorts(true), find: async () => ({ ...original, status: 'cancelled' }), send },
      ctx.tx,
      'm1',
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe('an email that is not delivered', () => {
  it('a final refusal marks the row failed and publishes EmailNotDelivered.v1 in the same transaction', async () => {
    const p = sendPorts(false);
    await sendQueued(p, ctx.tx, 'm1');
    expect(p.mark).toHaveBeenCalledWith(ctx.tx, 'm1', { status: 'failed' });
    expect(p.publishNotDelivered).toHaveBeenCalledExactlyOnceWith(
      ctx.tx,
      expect.objectContaining({ id: 'm1' }),
      'failed',
    );
  });

  it('an accepted email publishes nothing', async () => {
    const p = sendPorts(true);
    await sendQueued(p, ctx.tx, 'm1');
    expect(p.publishNotDelivered).not.toHaveBeenCalled();
  });

  const payload = {
    messageId: '0190d4a2-0000-7000-8000-0000000000e1',
    causedBy: '0190d4a2-0000-7000-8000-0000000000e2',
    template: 'evidence-request',
    status: 'bounced',
  };

  // SAFETY: mutation check: EmailNotDeliveredV1's payload made z.object (extra fields stripped, not refused) -> this test failed
  it.each([
    ['the recipient address', { to: 'sara.al.qahtani@example.com' }],
    ["the provider's diagnostic text", { detail: '550 5.1.1 mailbox unavailable' }],
    ['the subject', { subject: 'Evidence request for Senior AI Engineer' }],
  ])('the event refuses %s: opaque ids, the template and the status only', (_case, extra) => {
    expect(EmailNotDeliveredV1.payload.parse(payload)).toEqual(payload);
    expect(EmailNotDeliveredV1.payload.safeParse({ ...payload, ...extra }).success).toBe(false);
  });

  it('the event refuses an unknown template or status', () => {
    expect(EmailNotDeliveredV1.payload.safeParse({ ...payload, template: 'Hi Sara' }).success).toBe(false);
    expect(EmailNotDeliveredV1.payload.safeParse({ ...payload, status: 'sent' }).success).toBe(false);
  });
});
