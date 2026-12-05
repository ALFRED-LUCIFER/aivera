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
// A grant refreshes for 30 days from its code's exchange, however often it is used (AIV-P1-225).
// shortcut: no idle limit, as the recruiter session enforces none yet (tokenMaxAge in apps/web, though the workspace
// setting sessionIdleHours exists); add the same idle limit here when AIV-P1-002 (#66) enforces it on the session.
export const GRANT_TTL_SECONDS = 30 * 24 * 60 * 60;
/** A dynamically registered client not used for this long is deleted (AIV-P1-225). */
export const CLIENT_IDLE_SECONDS = 30 * 24 * 60 * 60;

export type OAuthErrorCode =
  | 'invalid_request'
  | 'invalid_target'
  | 'invalid_client'
  | 'invalid_grant'
  | 'unsupported_grant_type'
  | 'invalid_redirect_uri'
  | 'invalid_client_metadata'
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

/** 256 random bits, base64url: a code, a token, or the id of a client registered here (RFC 7591). */
const SECRET = /^[A-Za-z0-9_-]{43}$/;

// A client_id names its own metadata document: https, a path, no credentials or fragment (CIMD); or it is the opaque id
// this server gave a registered client.
const clientId = z.union([
  z
    .url({ protocol: /^https$/ })
    .max(500)
    .refine((value) => {
      // zod runs the refinement even when the URL check failed, so it parses without throwing.
      const url = URL.parse(value);
      return !!url && url.pathname !== '/' && !url.username && !url.password && !url.hash;
    }),
  z.string().regex(SECRET),
]);

const authorizeSchema = z.object({
  response_type: z.literal('code'),
  client_id: clientId,
  redirect_uri: z.string().max(500),
  // RFC 7636: an S256 challenge is 43 base64url characters; `plain` is refused.
  code_challenge: z.string().regex(SECRET),
  code_challenge_method: z.literal('S256'),
  resource: z.string().max(500),
  // Hosts' state lengths are not documented; 2,048 leaves room without letting a request grow unbounded.
  state: z.string().max(2048).optional(),
  scope: z.string().max(500).optional(),
});

/** `clientName` is null for a loopback callback: it proves only that the code returns to this computer (AIV-P1-254). */
export type AuthorizeRequest = z.output<typeof authorizeSchema> & { clientName: string | null };

// RFC 8252 section 7.3: a native app's loopback callback (Claude Code), http only, any port, exactly /callback. Matched
// on the raw string, never a parsed URL, so "127.1", "LOCALHOST" or "localhost@evil.example" are refused, not normalised.
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1)(?::([1-9]\d{0,4}))?\/callback$/;

/** The host of a loopback callback ("localhost" or "127.0.0.1"), or null when the redirect is not one. */
function loopbackHost(uri: string): string | null {
  const [, host, port] = LOOPBACK.exec(uri) ?? [];
  return host && Number(port ?? 1) <= 65535 ? host : null;
}

/** A loopback callback (RFC 8252 section 7.3): it proves only that a code returns to this computer, so it names no app. */
export const isLoopbackRedirect = (uri: string): boolean => loopbackHost(uri) !== null;

/** An allowed redirect's client name: a host's fixed name, null for a loopback callback, undefined when not allowed. */
function clientNameOf(uri: string, server: OAuthServer): string | null | undefined {
  // Object.hasOwn: a plain-object lookup would also find inherited keys ("constructor", "__proto__").
  if (Object.hasOwn(server.redirects, uri)) return server.redirects[uri];
  return loopbackHost(uri) ? null : undefined;
}

/** Checks an authorize request's parameters; the client's own metadata document is checked apart (checkClientMetadata). */
export function checkAuthorizeRequest(params: Record<string, unknown>, server: OAuthServer): AuthorizeRequest {
  const parsed = authorizeSchema.safeParse(params);
  if (!parsed.success) throw new OAuthError('invalid_request');
  // SAFETY: a code only ever goes to a host's own callback or this computer's loopback, never to a URL the request names.
  const clientName = clientNameOf(parsed.data.redirect_uri, server);
  if (clientName === undefined) throw new OAuthError('invalid_request');
  if (parsed.data.resource !== server.resource) throw new OAuthError('invalid_target');
  return { ...parsed.data, clientName };
}

const clientMetadataSchema = z
  .object({
    client_id: z.string(),
    redirect_uris: z.array(z.string()).min(1).max(20),
    token_endpoint_auth_method: z.string().optional(),
    token_endpoint_auth_methods_supported: z.array(z.string()).optional(),
  })
  // `none` (PKCE, the only method this server takes) must be one the client supports; it may prefer another (ChatGPT).
  .refine(({ token_endpoint_auth_method: one, token_endpoint_auth_methods_supported: many }) =>
    many ? many.includes('none') : (one ?? 'none') === 'none',
  );

/**
 * The client's metadata document (CIMD, or a client registered here) must name itself and list the redirect; a listed
 * loopback callback also covers the same host on another port (RFC 8252 section 7.3).
 */
export function checkClientMetadata(document: unknown, request: { client_id: string; redirect_uri: string }): void {
  const parsed = clientMetadataSchema.safeParse(document);
  const host = loopbackHost(request.redirect_uri);
  const listed = (uri: string) => uri === request.redirect_uri || (host !== null && loopbackHost(uri) === host);
  if (!parsed.success || parsed.data.client_id !== request.client_id || !parsed.data.redirect_uris.some(listed))
    throw new OAuthError('invalid_client');
}

const codeSchema = z.object({
  grant_type: z.literal('authorization_code'),
  code: z.string().min(1).max(200),
  redirect_uri: z.string().max(500),
  client_id: z.string().max(500),
  // RFC 7636: 43 to 128 unreserved characters.
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
  resource: z.string().max(500).optional(),
});

// RFC 6749 section 6; a scope sent with it is ignored: a refresh never widens the grant.
const refreshSchema = z.object({
  grant_type: z.literal('refresh_token'),
  refresh_token: z.string().min(1).max(200),
  client_id: z.string().max(500),
  resource: z.string().max(500).optional(),
});

export type TokenRequest = z.output<typeof codeSchema>;
export type RefreshRequest = z.output<typeof refreshSchema>;

export function parseTokenRequest(params: Record<string, unknown>): TokenRequest | RefreshRequest {
  const schema = { authorization_code: codeSchema, refresh_token: refreshSchema }[String(params['grant_type'])];
  if (!schema) throw new OAuthError('unsupported_grant_type');
  const parsed = schema.safeParse(params);
  if (!parsed.success) throw new OAuthError('invalid_request');
  return parsed.data;
}

/** A revocation request (RFC 7009): the token is the proof; a hint, if sent, is not needed to find it. */
export function parseRevokeRequest(params: Record<string, unknown>): string {
  const parsed = z.object({ token: z.string().min(1).max(200) }).safeParse(params);
  if (!parsed.success) throw new OAuthError('invalid_request');
  return parsed.data.token;
}

// RFC 7591 client metadata: a public client using the code grant; other fields, a client_name included, are ignored,
// since the consent page names a client from its redirect only.
const registrationSchema = z.object({
  redirect_uris: z.array(z.string().max(500)).min(1).max(5),
  token_endpoint_auth_method: z.literal('none').optional(),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).optional(),
  response_types: z.array(z.literal('code')).optional(),
});

/** A dynamic registration's redirects (RFC 7591), once each is an allowed host callback or a loopback callback. */
export function parseRegistration(body: unknown, server: OAuthServer): string[] {
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) throw new OAuthError('invalid_client_metadata');
  // SAFETY: open registration never widens where a code may go: only the hosts' own callbacks and loopback.
  if (!parsed.data.redirect_uris.every((uri) => clientNameOf(uri, server) !== undefined))
    throw new OAuthError('invalid_redirect_uri');
  return [...new Set(parsed.data.redirect_uris)];
}

/** SHA-256, base64url: the S256 challenge of a verifier, and how codes and tokens are stored (never in clear). */
export const sha256 = (value: string): string => createHash('sha256').update(value).digest('base64url');
