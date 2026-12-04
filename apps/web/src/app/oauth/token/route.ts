import { OAuthError, parseTokenRequest } from '@credalent/identity';
import { getOAuth, oauthError, oauthServer, paramsOf } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// The token endpoint (AIV-P1-224, AIV-P1-225): a form-encoded authorization code and PKCE verifier, or a refresh token,
// in; a 10-minute bearer token and a new refresh token out. The code and verifier, or the refresh token, are the proof
// (a public client has no secret); nothing here is logged.
export const POST = publicEntry(
  'exchanges a single-use code and its PKCE verifier, or a single-use refresh token, for tokens; the code or refresh token is the proof',
  async (request: Request): Promise<Response> => {
    if (!oauthServer()) return oauthError('not_found', 404);
    try {
      // Form-encoded only (RFC 6749 3.2): no multipart body is parsed on this public endpoint.
      const urlEncoded = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded');
      const form = urlEncoded ? await request.formData().catch(() => null) : null;
      if (!form) throw new OAuthError('invalid_request');
      const parsed = parseTokenRequest(paramsOf(form));
      const oauth = getOAuth();
      const { accessToken, refreshToken, expiresIn } =
        parsed.grant_type === 'refresh_token' ? await oauth.refresh(parsed) : await oauth.exchangeCode(parsed);
      return Response.json(
        { access_token: accessToken, token_type: 'Bearer', expires_in: expiresIn, refresh_token: refreshToken },
        { headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (error) {
      if (error instanceof OAuthError) return oauthError(error.code);
      throw error;
    }
  },
);
