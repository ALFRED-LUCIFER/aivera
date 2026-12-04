import { oauthServer } from '@/server/oauth';
import { publicEntry } from '@/server/publicEntry';

// RFC 8414 metadata of Credalent's authorization server for MCP clients (AIV-P1-224).
export const GET = publicEntry(
  'authorization server metadata (RFC 8414): public by definition, it describes endpoints and names no person',
  async (): Promise<Response> => {
    const server = oauthServer();
    if (!server) return Response.json({ error: 'not_found' }, { status: 404 });
    const { issuer } = server;
    return Response.json({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      registration_endpoint: `${issuer}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });
  },
);
