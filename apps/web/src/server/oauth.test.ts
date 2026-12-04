import { OAuthError } from '@credalent/identity';
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { checkAuthorize, oauthServer, TEST_CLIENT } from './oauth';

// AIV-P1-224: the authorize check with the client's metadata document (CIMD), as the web app wires it.

const settings = vi.hoisted(() => ({
  AUTH_URL: 'https://app.credalent.example' as string | undefined,
  OAUTH_TEST_CLIENT: 'off',
}));
vi.mock('./env', () => ({ env: () => settings }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7' }) }));
vi.mock('./db', () => ({ getDb: () => ({}) }));

beforeEach(() => {
  settings.AUTH_URL = 'https://app.credalent.example';
  settings.OAUTH_TEST_CLIENT = 'off';
});

const redirect = 'https://claude.ai/api/mcp/auth_callback';
const request = (clientId: string, change: Record<string, string> = {}) => ({
  response_type: 'code',
  client_id: clientId,
  redirect_uri: redirect,
  code_challenge: createHash('sha256').update('v'.repeat(43)).digest('base64url'),
  code_challenge_method: 'S256',
  resource: 'https://app.credalent.example/api/mcp',
  ...change,
});
const documentFor = (clientId: string) => async () => ({
  data: Buffer.from(JSON.stringify({ client_id: clientId, redirect_uris: [redirect] })),
});
const notJson = async () => ({ data: Buffer.from('<html>') });
const codeOf = (promise: Promise<unknown>) =>
  promise.then(
    () => 'accepted',
    (error: unknown) => (error instanceof OAuthError ? error.code : error),
  );
const server = () => {
  const found = oauthServer();
  if (!found) throw new Error('no server');
  return found;
};

describe('checkAuthorize', () => {
  it('accepts a client whose document lists the redirect, and fetches it once for the next five minutes', async () => {
    const client = 'https://claude.ai/oauth/one.json';
    const fetch = vi.fn(documentFor(client));
    expect(await codeOf(checkAuthorize(request(client), server(), fetch))).toBe('accepted');
    expect(await codeOf(checkAuthorize(request(client), server(), fetch))).toBe('accepted');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  // SAFETY: mutation check: accepted a null document (skipped checkClientMetadata) -> this test failed
  it('refuses a client whose document is over the size limit, unreachable or not JSON as invalid_client', async () => {
    // The guarded fetch answers null for a body over 5 KB, a timeout or a refused address.
    expect(await codeOf(checkAuthorize(request('https://claude.ai/oauth/big.json'), server(), async () => null))).toBe(
      'invalid_client',
    );
    expect(await codeOf(checkAuthorize(request('https://claude.ai/oauth/html.json'), server(), notJson))).toBe(
      'invalid_client',
    );
  });

  // SAFETY: mutation check: added the test client's redirect whatever OAUTH_TEST_CLIENT says -> this test failed
  it("refuses the end-to-end tests' client and its callback unless OAUTH_TEST_CLIENT is on", async () => {
    const test = request(TEST_CLIENT.id, { redirect_uri: TEST_CLIENT.redirect });
    const fetch = vi.fn(async () => null);
    expect(await codeOf(checkAuthorize(test, server(), fetch))).toBe('invalid_request');
    settings.OAUTH_TEST_CLIENT = 'on';
    expect(await codeOf(checkAuthorize(test, server(), fetch))).toBe('accepted');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('has no server without a public origin', () => {
    settings.AUTH_URL = undefined;
    expect(oauthServer()).toBeNull();
  });
});
