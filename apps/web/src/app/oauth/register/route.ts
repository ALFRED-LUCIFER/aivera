import { OAuthError, parseRegistration } from '@credalent/identity';
import { addressOf, getOAuth, oauthError, oauthServer } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';
import { windowLimiter } from '@/server/rateLimit';

// Each address may register 20 clients an hour; registration is open to anyone.
const allowRegister = windowLimiter(20, 60 * 60_000);

// Dynamic client registration (RFC 7591, AIV-P1-225) for hosts that do not use a client ID metadata document. Open, but
// a registered client may only use the hosts' allowlisted callbacks or this computer's loopback callback (AIV-P1-254), so
// it can never receive a code anywhere else.
export const POST = publicEntry(
  'dynamic client registration (RFC 7591): open, rate-limited per address, and only for the allowlisted host callbacks or loopback',
  async (request: Request): Promise<Response> => {
    const server = oauthServer();
    if (!server) return oauthError('not_found', 404);
    // SAFETY: counted before anything is read or stored, so a refused registration stores nothing.
    if (!allowRegister(addressOf(request.headers), Date.now())) return oauthError('temporarily_unavailable', 429);
    try {
      const json = request.headers.get('content-type')?.startsWith('application/json');
      const body: unknown = json ? await request.json().catch(() => null) : null;
      const redirectUris = parseRegistration(body, server);
      const clientId = await getOAuth().registerClient(redirectUris);
      return Response.json(
        {
          client_id: clientId,
          redirect_uris: redirectUris,
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
        },
        { status: 201, headers: { 'Cache-Control': 'no-store' } },
      );
    } catch (error) {
      if (error instanceof OAuthError) return oauthError(error.code);
      throw error;
    }
  },
);
