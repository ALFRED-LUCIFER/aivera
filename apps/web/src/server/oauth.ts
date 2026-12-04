import { createCvFetcher } from '@credalent/files/composition';
import {
  checkAuthorizeRequest,
  checkClientMetadata,
  HOST_REDIRECTS,
  OAuthError,
  type AuthorizeRequest,
  type OAuthContract,
  type OAuthServer,
} from '@credalent/identity';
import { createOAuth } from '@credalent/identity/composition';
import { headers } from 'next/headers';
import { getDb } from './db';
import { env } from './env';
import { windowLimiter } from './rateLimit';

// Credalent's OAuth authorization server for MCP clients (AIV-P1-224, ADR-021 point 9), wired for the web app: its
// issuer is the public origin, its one resource the MCP endpoint (AIV-P1-226).

/** The end-to-end tests' stand-in client (OAUTH_TEST_CLIENT, local only): its callback is a page the test intercepts. */
export const TEST_CLIENT = {
  id: 'https://client.credalent.example/oauth/metadata.json',
  redirect: 'https://client.credalent.example/callback',
};

/** The server's settings, or null without a public origin (AUTH_URL): then every OAuth route answers 404. */
export function oauthServer(): OAuthServer | null {
  const { AUTH_URL, OAUTH_TEST_CLIENT } = env();
  if (!AUTH_URL) return null;
  const issuer = new URL(AUTH_URL).origin;
  const redirects =
    // The stand-in client's name is not translated: it exists only in local end-to-end runs.
    OAUTH_TEST_CLIENT === 'on' ? { ...HOST_REDIRECTS, [TEST_CLIENT.redirect]: 'Test client' } : HOST_REDIRECTS;
  return { issuer, resource: `${issuer}/api/mcp`, redirects };
}

type FetchDocument = (url: string) => Promise<{ data: Buffer } | null>;

// A client's metadata document: SSRF-guarded (https, public addresses only), 5 s, 5 KB, no redirects.
const fetchDocument: FetchDocument = createCvFetcher({
  limits: { timeoutMs: 5_000, maxBytes: 5_120, maxRedirects: 0 },
});
// Each address may make a server fetch up to 20 documents a minute; the authorize endpoint is public.
const allowFetch = windowLimiter(20, 60_000);
// shortcut: a checked client and redirect is trusted for five minutes per replica, not revalidated by ETag; upgrade
// when a host changes its document often enough to matter.
const checked = new Map<string, number>();
const FIVE_MINUTES = 5 * 60_000;

/**
 * The caller's address, to rate-limit by: behind Azure Container Apps' ingress the last X-Forwarded-For entry is the
 * address the ingress saw; the earlier ones are the client's to write.
 */
export const addressOf = (requestHeaders: Headers): string =>
  requestHeaders.get('x-forwarded-for')?.split(',').at(-1)?.trim() || 'unknown';

async function clientDocument(clientId: string, fetch: FetchDocument): Promise<unknown> {
  if (env().OAUTH_TEST_CLIENT === 'on' && clientId === TEST_CLIENT.id)
    return { client_id: TEST_CLIENT.id, redirect_uris: [TEST_CLIENT.redirect] };
  // A client registered here (RFC 7591, AIV-P1-225) has an opaque id; any other names its own metadata document.
  if (!URL.canParse(clientId)) return getOAuth().findClient(clientId);
  if (!allowFetch(addressOf(await headers()), Date.now())) throw new OAuthError('temporarily_unavailable');
  const fetched = await fetch(clientId);
  try {
    return fetched && JSON.parse(fetched.data.toString('utf8'));
  } catch {
    return null;
  }
}

/**
 * An authorize request, checked with its client's own metadata document (CIMD); throws `OAuthError`. A document over
 * 5 KB, slow, unreachable or not JSON is `invalid_client`. Exported `fetch` for its test.
 */
export async function checkAuthorize(
  params: Record<string, unknown>,
  server: OAuthServer,
  fetch: FetchDocument = fetchDocument,
): Promise<AuthorizeRequest> {
  const request = checkAuthorizeRequest(params, server);
  const key = `${request.client_id} ${request.redirect_uri}`;
  if ((checked.get(key) ?? 0) > Date.now()) return request;
  checkClientMetadata(await clientDocument(request.client_id, fetch), request);
  // Bounded: a flood of new clients clears the table rather than growing it.
  if (checked.size >= 100) checked.clear();
  checked.set(key, Date.now() + FIVE_MINUTES);
  return request;
}

/** The request's query or form as plain strings, the shape the checks take. */
export const paramsOf = (entries: Iterable<[string, FormDataEntryValue]>): Record<string, string> =>
  Object.fromEntries([...entries].filter((entry): entry is [string, string] => typeof entry[1] === 'string'));

/** An RFC 6749 error response; never cached, and it carries the code alone. */
export const oauthError = (code: string, status = 400): Response =>
  Response.json({ error: code }, { status, headers: { 'Cache-Control': 'no-store' } });

let oauth: OAuthContract | undefined;
export const getOAuth = (): OAuthContract => (oauth ??= createOAuth(getDb()));
