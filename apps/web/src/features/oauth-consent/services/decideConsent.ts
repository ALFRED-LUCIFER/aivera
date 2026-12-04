'use server';

import { OAuthError } from '@credalent/identity';
import type { Route } from 'next';
import { forbidden, notFound, redirect } from 'next/navigation';
import { signInPath } from '@/features/sign-in/domain/signIn.ts';
import { getSessionUserId } from '@/server/auth';
import { checkAuthorize, getOAuth, oauthServer, paramsOf } from '@/server/oauth';
import { sessionEntry } from '@/server/publicEntry';

/**
 * Session only: the grant is the signed-in recruiter's own, before any workspace is chosen (workspaces are checked on
 * each MCP call, AIV-P1-226). The posted request is checked again in full; "Allow" stores a single-use code for this
 * user and "Cancel" stores nothing. Either way the browser returns to the host's callback with `state` and `iss`.
 */
export const decideConsent = sessionEntry(
  'the signed-in recruiter allows or declines an MCP client acting as themselves; the code is bound to that user',
  async (form: FormData): Promise<void> => {
    const userId = await getSessionUserId();
    // A session that ended between the page and the post signs in again and comes back to the same request.
    if (!userId) {
      // Only the request's own fields: not the button's value or Next.js's action fields ($ACTION_…).
      const request = Object.entries(paramsOf(form)).filter(([name]) => !name.startsWith('$') && name !== 'decision');
      redirect(signInPath('/oauth/consent', `?${new URLSearchParams(request)}`) as Route);
    }
    const server = oauthServer();
    if (!server) notFound();
    let request;
    try {
      request = await checkAuthorize(paramsOf(form), server);
    } catch (error) {
      if (error instanceof OAuthError) forbidden();
      throw error;
    }
    const back = new URL(request.redirect_uri);
    if (form.get('decision') === 'allow') back.searchParams.set('code', await getOAuth().issueCode(userId, request));
    else back.searchParams.set('error', 'access_denied');
    if (request.state !== undefined) back.searchParams.set('state', request.state);
    back.searchParams.set('iss', server.issuer);
    // The host's own callback, one of the allowlisted redirects checked above.
    redirect(back.toString() as Route);
  },
);
