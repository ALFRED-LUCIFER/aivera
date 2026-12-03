// Builds the candidate-accounts module for an app (ADR-002: only apps import this).
// Not the @credalent/db index: it also exports the migrator, whose module paths do not resolve inside a Next.js bundle.
import type { Db, Tx } from '@credalent/db/client';
import { enqueue } from '@credalent/db/outbox';
import { uuidv7 } from '@credalent/db/uuidv7';
import { withCandidateAccount } from '@credalent/db/with-workspace';
import { sql } from 'drizzle-orm';
import { accountsUseCases, type Ports } from './application/accounts.ts';

export { CONSENT_TEXT_VERSION, CvNotAccepted, submitApplication } from './application/applyToJob.ts';
export type { ApplyForm, ApplyPorts, SignedIn } from './application/applyToJob.ts';
import { ConsentWithdrawnV1, type CandidateAccountsContract } from './contracts/index.ts';
import { accountStore } from './infrastructure/repository.ts';
import { outbox } from './infrastructure/schema.ts';

const publishConsentWithdrawn: Ports['publishConsentWithdrawn'] = (tx, consent, withdrawnAt) =>
  enqueue(tx, outbox, ConsentWithdrawnV1, {
    workspaceId: consent.workspaceId,
    payload: { consentId: consent.id, jobId: consent.jobId },
    dedupeKey: `consent-withdrawn:${consent.id}`,
    occurredAt: withdrawnAt,
  });

/** `now` is the injected clock (AGENTS.md 3.9); tests pass a fixed one. */
export function createCandidateAccounts(db: Db, now: () => Date = () => new Date()): CandidateAccountsContract {
  return accountsUseCases({
    storeFor: accountStore,
    inAccount: (accountId, work) => withCandidateAccount(db, accountId, work),
    publishConsentWithdrawn,
    newId: () => uuidv7(),
    now,
  });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The same module over a transaction the caller already holds (AIV-P3-008): an application from a signed-in candidate
 * records the consent and the workspace link in the workspace transaction that writes the application and its outbox
 * event, so all commit or roll back together. `withAccount` here only sets the account's row-level security setting in
 * that transaction and ensures the account; `identityUserId` comes from the server-side candidate session only.
 */
export function candidateAccountsIn(tx: Tx, now: () => Date = () => new Date()): CandidateAccountsContract {
  return accountsUseCases({
    storeFor: accountStore,
    inAccount: async (accountId, work) => {
      if (!UUID.test(accountId)) throw new Error('candidateAccountsIn needs a candidate account id (uuid)');
      // Put back what the transaction had after the work, so a workspace transaction never keeps the account's scope
      // (the files policies show an account's files to whoever holds its setting).
      const [before] = await tx.execute<{ account: string | null }>(
        sql`select current_setting('app.candidate_account_id', true) as account`,
      );
      await tx.execute(sql`select set_config('app.candidate_account_id', ${accountId}, true)`);
      // Not in a `finally`: after a failed statement the transaction is aborted and rolls back anyway.
      const result = await work(tx);
      await tx.execute(sql`select set_config('app.candidate_account_id', ${before?.account ?? ''}, true)`);
      return result;
    },
    publishConsentWithdrawn,
    newId: () => uuidv7(),
    now,
  });
}
