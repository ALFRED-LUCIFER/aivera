import { OAuthError, parseRevokeRequest } from '@credalent/identity';
import { getOAuth, oauthError, oauthServer, paramsOf } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// The revocation endpoint (RFC 7009, AIV-P1-225): a form-encoded access or refresh token in; its grant, with every token
// from it, revoked. Unknown tokens get the same 200, so the answer tells nothing about a token.
export const POST = publicEntry(
  'revokes the grant of an access or refresh token (RFC 7009); holding the token is the proof, and revoking only removes access',
  async (request: Request): Promise<Response> => {
    if (!oauthServer()) return oauthError('not_found', 404);
    try {
      const urlEncoded = request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded');
      const form = urlEncoded ? await request.formData().catch(() => null) : null;
      if (!form) throw new OAuthError('invalid_request');
      await getOAuth().revokeToken(parseRevokeRequest(paramsOf(form)));
      return new Response(null, { status: 200, headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
      if (error instanceof OAuthError) return oauthError(error.code);
      throw error;
    }
  },
);
