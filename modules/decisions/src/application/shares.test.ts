import type { WorkspaceContext } from '@credalent/workspaces';
import { describe, expect, it } from 'vitest';
import { responsesInput, shareInputSchema, shareUseCases, type SharePorts } from './shares.ts';

// AIV-P1-218: who one share sends the pack to. Synthetic cast only.
const PACK = '0190d4a2-0000-7000-9000-000000000010';
const view = { members: [{ candidateId: '0190d4a2-0000-7000-9000-000000000020' }] };
const person = (n: number, email = `panel.${n}@example.com`) => ({ name: `Panel ${n}`, email, view });
const parse = (recipients: unknown[]) => shareInputSchema.safeParse({ packId: PACK, recipients }).success;

describe('shareInputSchema: 1 to 10 recipients, each a valid address, none twice', () => {
  it('takes one and ten, refuses none and eleven', () => {
    expect(parse([person(1)])).toBe(true);
    expect(parse(Array.from({ length: 10 }, (_, i) => person(i)))).toBe(true);
    expect(parse([])).toBe(false);
    expect(parse(Array.from({ length: 11 }, (_, i) => person(i)))).toBe(false);
  });

  it('refuses the whole share for one bad address, or one address listed twice', () => {
    expect(parse([person(1), person(2, 'not-an-address'), person(3)])).toBe(false);
    expect(parse([person(1, 'cpo.payments@example.com'), person(2, 'CPO.Payments@example.com')])).toBe(false);
  });
});

describe('sharePack: one link per recipient, audits last (AIV-P1-218)', () => {
  const log: string[] = [];
  const pack = { id: PACK, workspaceId: 'w1', jobId: 'job-1' };
  let n = 0;
  // Only the ports sharePack reaches; the rest are never called here.
  const ports = {
    storeFor: () => ({ findPack: async () => pack }),
    job: async () => ({ jobId: 'job-1' }),
    authorize: async () => undefined,
    newId: () => `share-${++n}`,
    now: () => new Date('2026-12-04T08:00:00.000Z'),
    shareDays: async () => 14,
    newToken: () => ({ token: `t${n}`, hash: `h${n}` }),
    shareStoreFor: () => ({ insert: async (s: { clientName: string }) => void log.push(`insert ${s.clientName}`) }),
    auditShared: async (_c: unknown, _p: unknown, s: { clientName: string }) => void log.push(`audit ${s.clientName}`),
  } as unknown as SharePorts;
  const ctx = { workspaceId: 'w1', userId: 'u-ayesha', role: 'recruiter', tx: {} } as WorkspaceContext;

  // SAFETY: mutation check: audited each share inside the insert loop -> this test failed (audit before the second insert)
  it('stores and queues every link before the first pack.shared entry', async () => {
    const { links } = await shareUseCases(ports).sharePack(
      ctx,
      { packId: PACK, recipients: [person(1), person(2)] },
      async (s) => void log.push(`email ${s.clientEmail}`),
    );
    expect(links.map((l) => l.clientName)).toEqual(['Panel 1', 'Panel 2']);
    expect(log).toEqual([
      'insert Panel 1',
      'email panel.1@example.com',
      'insert Panel 2',
      'email panel.2@example.com',
      'audit Panel 1',
      'audit Panel 2',
    ]);
  });
});

// AIV-P1-282: "I'll join the interview" and up to three times, with an Interview answer only.
// SAFETY: mutation check: removed the willJoin refine from responsesInput -> this test failed (joining with Not now passed)
describe('responsesInput: joining the interview', () => {
  const SARA = '0190d4a2-0000-7000-9000-000000000020';
  const TUE = { start: '2026-12-09T06:00:00.000Z', end: '2026-12-09T08:00:00.000Z' };
  const ok = (answer: Record<string, unknown>) => responsesInput.safeParse([{ candidateId: SARA, ...answer }]).success;
  it('takes Interview with or without joining, and up to three times', () => {
    expect(ok({ choice: 'interview' })).toBe(true);
    expect(ok({ choice: 'interview', willJoin: true, times: [TUE, TUE, TUE] })).toBe(true);
  });
  it('refuses joining or times with another answer, a time ending before it starts, and four times', () => {
    expect(ok({ choice: 'hold', willJoin: true })).toBe(false);
    expect(ok({ choice: 'question', feedback: 'When?', times: [TUE] })).toBe(false);
    expect(ok({ choice: 'interview', times: [{ start: TUE.end, end: TUE.start }] })).toBe(false);
    expect(ok({ choice: 'interview', times: [TUE, TUE, TUE, TUE] })).toBe(false);
  });
});
