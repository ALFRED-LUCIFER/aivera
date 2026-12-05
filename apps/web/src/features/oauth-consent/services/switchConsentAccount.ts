'use server';

import { signInPath } from '@/features/sign-in/domain/signIn.ts';
import { endOwnSession } from '@/server/auth';
import { paramsOf } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

/**
 * "Use another account" on the consent page (AIV-P1-262): ends only the caller's own session, as Sign out does, and
 * returns to sign-in with the same authorization request, so the grant goes to the account they sign in as next. A
 * `publicEntry` like Sign out: it reads no session. The sign-in page's `safeNext` keeps the return on /oauth/consent,
 * which checks the request again.
 */
export const switchConsentAccount = publicEntry(
  "ends only the caller's own session, then signs in again for the same authorization request",
  async (form: FormData): Promise<void> => {
    // Only the request's own fields: not Next.js's action fields ($ACTION_…). No email: the session is not read.
    const request = Object.entries(paramsOf(form)).filter(([name]) => !name.startsWith('$'));
    await endOwnSession(signInPath('/oauth/consent', `?${new URLSearchParams(request)}`));
  },
);
