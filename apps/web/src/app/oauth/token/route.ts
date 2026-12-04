import { OAuthError, parseTokenRequest } from '@credalent/identity';
import { getOAuth, oauthError, oauthServer, paramsOf } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// The token endpoint (AIV-P1-224): a form-encoded authorization code and PKCE verifier in, a 10-minute bearer token
// out. The code and the verifier are the proof (a public client has no secret); nothing here is logged.
export const POST = publicEntry(
  'exchanges a single-use authorization code and its PKCE verifier for an access token; the code is the proof',
  async (request: Request): Promise<Response> => {
    if (!oauthServer()) return oauthError('not_found', 404);
    try {
      // Form-encoded only (RFC 6749 3.2): no multipart body is parsed on this public endpoint.
      const urlEncoded = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded');
      const form = urlEncoded ? await request.formData().catch(() => null) : null;
      if (!form) throw new OAuthError('invalid_request');
      const { accessToken, expiresIn } = await getOAuth().exchangeCode(parseTokenRequest(paramsOf(form)));
      return Response.json(
        { access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (error) {
      if (error instanceof OAuthError) return oauthError(error.code);
      throw error;
    }
  },
);
