import { OAuthError } from '@credalent/identity';
import { checkAuthorize, oauthError, oauthServer } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// The authorization endpoint (AIV-P1-224): checks the request and the client's metadata document, then sends the
// person to the consent page, which asks them to sign in first. A refusal is an RFC 6749 error code and nothing else;
// it is answered here rather than at the redirect, so a code or an error goes only where every check has passed.
export const GET = publicEntry(
  'starts the OAuth authorization: checks the request, then hands over to the consent page, which needs a session',
  async (request: Request): Promise<Response> => {
    const server = oauthServer();
    if (!server) return oauthError('not_found', 404);
    const { searchParams } = new URL(request.url);
    try {
      await checkAuthorize(Object.fromEntries(searchParams), server);
    } catch (error) {
      if (error instanceof OAuthError)
        return oauthError(error.code, error.code === 'temporarily_unavailable' ? 429 : 400);
      throw error;
    }
    return Response.redirect(new URL(`/oauth/consent?${searchParams}`, server.issuer), 303);
  },
);
