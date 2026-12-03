import type { CandidateAccountsContract } from '@credalent/candidate-accounts';
import { createCandidateAccounts } from '@credalent/candidate-accounts/composition';
import { getIdentity } from './auth';
import { getDb } from './db';

// The candidate's own account (AIV-P3-006, ADR-009), for candidate pages only, always with the user from the candidate
// session (candidateAuth.ts). Recruiter code never reads it.

let accounts: CandidateAccountsContract | undefined;
export const getCandidateAccounts = (): CandidateAccountsContract => (accounts ??= createCandidateAccounts(getDb()));

/** The identity user's display name from the tenant, to prefill sign-up; null when there is none. */
export const identityDisplayName = async (userId: string): Promise<string | null> =>
  (await getIdentity().getUser(userId))?.displayName ?? null;

/** The identity user's verified email, to prefill the apply form (AIV-P3-008); null when there is none. */
export const identityEmail = async (userId: string): Promise<string | null> =>
  (await getIdentity().getUser(userId))?.email ?? null;
