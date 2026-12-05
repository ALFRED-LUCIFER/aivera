import type { Route } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { rememberCookie, safeNext, SIGN_UP_PARAMS, signUpRedirect } from '@/features/sign-in/domain/signIn.ts';
import { authConfigured, getSessionUserId, signIn } from '@/server/auth';
import { publicEntry } from '@/server/publicEntry';

// The home page's "Create your workspace" (AIV-P1-059), and the sign-in page's, which keeps its `next`. A route
// handler, not a page, because starting the OIDC flow sets the PKCE, state and nonce cookies, which a Server Component
// render cannot.
export const GET = publicEntry(
  'starts the OIDC sign-up; a signed-in user is only redirected to the desk or the sanitised next',
  async (request: Request): Promise<Response | undefined> => {
    // A link prefetch is a fetch, not a navigation, and a browser prerender says so in Sec-Purpose. Starting the flow
    // for either overwrites the PKCE, state and nonce cookies of a sign-in already at the tenant, whose callback then
    // fails (AIV-P0-009, seen on Azure dev).
    const mode = request.headers.get('sec-fetch-mode');
    const speculative = request.headers.get('sec-purpose')?.includes('prefetch');
    if ((mode && mode !== 'navigate') || speculative) return new Response(null, { status: 204 });
    const next = safeNext(new URL(request.url).searchParams.get('next'));
    const target = signUpRedirect(authConfigured(), (await getSessionUserId()) !== null, next);
    // `next` came through safeNext: the desk, /ops, /invite or /oauth/consent only.
    if (target) redirect(target as Route);
    // A "Keep me signed in" left by an earlier sign-in on this browser must not give this sign-up a 30-day session.
    (await cookies()).set(rememberCookie(false));
    await signIn('entra', { redirectTo: next }, SIGN_UP_PARAMS);
    return undefined; // Not reached: signIn redirects by throwing.
  },
);
