import { createHash } from 'node:crypto';
import { z } from 'zod';

// Credalent's OAuth 2.1 authorization server for MCP clients (AIV-P1-224, ADR-021 point 9): the authorization code
// grant with PKCE S256 only, the resource (RFC 8707) as the token's audience, and client ID metadata documents (CIMD).
// Pure rules: no I/O.

/** The hosts' fixed callbacks and the name the consent page shows for each (ADR-021): never a name a client sends. */
export const HOST_REDIRECTS: Readonly<Record<string, string>> = {
  'https://chatgpt.com/connector_platform_oauth_redirect': 'ChatGPT',
  'https://claude.ai/api/mcp/auth_callback': 'Claude',
};

export const CODE_TTL_SECONDS = 120;
export const ACCESS_TOKEN_TTL_SECONDS = 600;

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_target'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'temporarily_unavailable';

/** An RFC 6749 error; its message is the code alone, so no request value reaches a log or a response. */
export class OAuthError extends Error {
  readonly code: OAuthErrorCode;
  constructor(code: OAuthErrorCode) {
    super(code);
    this.name = 'OAuthError';
    this.code = code;
  }
}

/** The server's own settings: its issuer, the one resource it issues tokens for, and the redirects it allows. */
export type OAuthServer = { issuer: string; resource: string; redirects: Readonly<Record<string, string>> };

// A client_id names its own metadata document: https, a path, no credentials or fragment (CIMD).
const clientId = z
  .url({ protocol: /^https$/ })
  .max(500)
  .refine((value) => {
    const url = new URL(value);
    return url.pathname !== '/' && !url.username && !url.password && !url.hash;
  });

const authorizeSchema = z.object({
  response_type: z.literal('code'),
  client_id: clientId,
  redirect_uri: z.string().max(500),
  // RFC 7636: an S256 challenge is 43 base64url characters; `plain` is refused.
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  resource: z.string().max(500),
  // Hosts' state lengths are not documented; 2,048 leaves room without letting a request grow unbounded.
  state: z.string().max(2048).optional(),
  scope: z.string().max(500).optional(),
});

export type AuthorizeRequest = z.output<typeof authorizeSchema> & { clientName: string };

/** Checks an authorize request's parameters; the client's own metadata document is checked apart (checkClientMetadata). */
export function checkAuthorizeRequest(params: Record<string, unknown>, server: OAuthServer): AuthorizeRequest {
  const parsed = authorizeSchema.safeParse(params);
  if (!parsed.success) throw new OAuthError('invalid_request');
  // SAFETY: a code only ever goes to a host's own callback, never to a URL the request names.
  const clientName = server.redirects[parsed.data.redirect_uri];
  if (clientName === undefined) throw new OAuthError('invalid_request');
  if (parsed.data.resource !== server.resource) throw new OAuthError('invalid_target');
  return { ...parsed.data, clientName };
}

const clientMetadataSchema = z.object({
  client_id: z.string(),
  redirect_uris: z.array(z.string()).min(1).max(20),
  // A public client: PKCE is its proof, and no secret is held for it.
  token_endpoint_auth_method: z.literal('none').default('none'),
});

/** The client's metadata document must name itself and list the redirect (CIMD). */
export function checkClientMetadata(document: unknown, request: { client_id: string; redirect_uri: string }): void {
  const parsed = clientMetadataSchema.safeParse(document);
  if (
    !parsed.success ||
    parsed.data.client_id !== request.client_id ||
    !parsed.data.redirect_uris.includes(request.redirect_uri)
  )
    throw new OAuthError('invalid_client');
}

const tokenSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1).max(200),
  redirect_uri: z.string().max(500),
  client_id: z.string().max(500),
  // RFC 7636: 43 to 128 unreserved characters.
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  resource: z.string().max(500).optional(),
});

export type TokenRequest = z.output<typeof tokenSchema>;

export function parseTokenRequest(params: Record<string, unknown>): TokenRequest {
  if (params['grant_type'] !== 'authorization_code') throw new OAuthError('unsupported_grant_type');
  const parsed = tokenSchema.safeParse(params);
  if (!parsed.success) throw new OAuthError('invalid_request');
  return parsed.data;
}

/** SHA-256, base64url: the S256 challenge of a verifier, and how codes and tokens are stored (never in clear). */
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url');
