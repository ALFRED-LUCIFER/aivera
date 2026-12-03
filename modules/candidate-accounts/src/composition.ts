// Builds the candidate-accounts module for an app (ADR-002: only apps import this).
// Not the @credalent/db index: it also exports the migrator, whose module paths do not resolve inside a Next.js bundle.
import type { Db } from '@credalent/db/client';
import { enqueue } from '@credalent/db/outbox';
import { uuidv7 } from '@credalent/db/uuidv7';
import { withCandidateAccount } from '@credalent/db/with-workspace';
import { accountsUseCases } from './application/accounts.ts';
import { ConsentWithdrawnV1, type CandidateAccountsContract } from './contracts/index.ts';
import { accountStore } from './infrastructure/repository.ts';
import { outbox } from './infrastructure/schema.ts';

/** `now` is the injected clock (AGENTS.md 3.9); tests pass a fixed one. */
export function createCandidateAccounts(db: Db, now: () => Date = () => new Date()): CandidateAccountsContract {
  return accountsUseCases({
    storeFor: accountStore,
    inAccount: (accountId, work) => withCandidateAccount(db, accountId, work),
    publishConsentWithdrawn: (tx, consent, withdrawnAt) =>
      enqueue(tx, outbox, ConsentWithdrawnV1, {
        workspaceId: consent.workspaceId,
        payload: { consentId: consent.id, jobId: consent.jobId },
        dedupeKey: `consent-withdrawn:${consent.id}`,
        occurredAt: withdrawnAt,
      }),
    newId: () => uuidv7(),
    now,
  });
}
