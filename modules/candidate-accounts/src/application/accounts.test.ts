import type { Tx } from '@credalent/db';
import { describe, expect, it } from 'vitest';
import { ConsentWithdrawnV1 } from '../contracts/index.ts';
import type { Consent } from '../domain/account.ts';
import { accountsUseCases, type AccountStore, type Ports } from './accounts.ts';

const WS = '0190d4a2-0000-7000-8000-000000000001';
const JOB = '0190d4a2-0000-7000-8000-000000000101';
const ACCOUNT = '0190d4a2-0000-7000-8000-000000000301';
const NOW = new Date('2026-11-19T09:00:00.000Z');
const tx = {} as Tx;
const open: Consent = {
  id: '0190d4a2-0000-7000-8000-000000000201',
  accountId: ACCOUNT,
  purpose: 'apply_to_job',
  workspaceId: WS,
  jobId: JOB,
  grantedAt: NOW,
  textVersion: 'apply-v1',
  withdrawnAt: null,
};

function build(consent: Consent) {
  const published: unknown[][] = [];
  const store = {
    getConsentForUpdate: async () => consent,
    setWithdrawn: async () => undefined,
  } as unknown as AccountStore;
  const ports: Ports = {
    storeFor: () => store,
    inAccount: (_id, work) => work(tx),
    publishConsentWithdrawn: async (...args) => void published.push(args),
    newId: () => 'id',
    now: () => NOW,
  };
  return { accounts: accountsUseCases(ports), published };
}

describe('withdrawing a consent publishes ConsentWithdrawn.v1', () => {
  // SAFETY: mutation check: removed the publishConsentWithdrawn call from withdrawConsent -> this test failed
  it('in the caller transaction, with the consent, its workspace and job, and the withdrawal time', async () => {
    const { accounts, published } = build(open);
    await accounts.withdrawConsent({ accountId: ACCOUNT, tx }, open.id);
    expect(published).toEqual([[tx, { id: open.id, workspaceId: WS, jobId: JOB }, NOW]]);
  });

  it('publishes nothing for a CV check, which reaches no workspace', async () => {
    const cvCheck = { ...open, purpose: 'cv_check', workspaceId: null, jobId: null } as const;
    const { accounts, published } = build(cvCheck);
    await accounts.withdrawConsent({ accountId: ACCOUNT, tx }, open.id);
    expect(published).toEqual([]);
  });
});

describe('the ConsentWithdrawn.v1 payload', () => {
  it('holds the two opaque ids and nothing else: a name or email is refused, not stripped', () => {
    const ids = { consentId: open.id, jobId: JOB };
    expect(ConsentWithdrawnV1.payload.parse(ids)).toEqual(ids);
    expect(() => ConsentWithdrawnV1.payload.parse({ ...ids, email: 'sara@example.com' })).toThrow();
    expect(() => ConsentWithdrawnV1.payload.parse({ ...ids, jobId: 'not-an-id' })).toThrow();
  });
});
