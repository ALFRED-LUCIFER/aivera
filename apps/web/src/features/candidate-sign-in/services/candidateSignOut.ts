'use server';

import { redirect } from 'next/navigation';
import { candidateAuthConfigured, signOut } from '@/server/candidateAuth';
import { candidateSite } from '@/server/flags';
import { publicEntry } from '@/server/publicEntry';
import { CANDIDATE_SIGN_IN } from '../domain/candidateSignIn';

/**
 * Ends only the caller's own candidate session (clears `__Host-credalent-candidate`, never the recruiter cookie)
 * and lands on the candidate sign-in page. The next sign-in asks again at the tenant (prompt=login).
 */
export const candidateSignOut = publicEntry("ends only the caller's own candidate session", async (): Promise<void> => {
  // Closed while the pilot runs (AIV-P2-094).
  candidateSite();
  // With no candidate settings there is no candidate session to end.
  if (!candidateAuthConfigured()) redirect(CANDIDATE_SIGN_IN);
  await signOut({ redirectTo: CANDIDATE_SIGN_IN });
});
