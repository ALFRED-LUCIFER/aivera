import { createHash } from 'node:crypto';
import { OAuthError } from '@credalent/identity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as authorize } from '../app/oauth/authorize/route';
import { POST as register } from '../app/oauth/register/route';
import { POST as revoke } from '../app/oauth/revoke/route';
import { POST as token } from '../app/oauth/token/route';
import { decideConsent } from '../features/oauth-consent/services/decideConsent';
import { TEST_CLIENT } from './oauth';

// AIV-P1-224 and AIV-P1-225: the authorize, consent, token, revocation and registration handlers end to end, with the store faked (the store itself is
// tests/integration/src/oauth.test.ts), to prove what reaches output and which URLs carry what.

const h = vi.hoisted(() => {
  class Redirect extends Error {
    readonly url: string;
    constructor(url: string) {
      super('NEXT_REDIRECT');
      this.url = url;
    }
  }
  const CODE = 'code-secret-0123456789-abcdefghijklmnopqrstu';
  const TOKEN = 'token-secret-0123456789-abcdefghijklmnopqrst';
  const REFRESH = 'refresh-secret-0123456789-abcdefghijklmnopq';
  const CLIENT = 'registered-client-0123456789-abcdefghijklmn';
  const tokens = { accessToken: TOKEN, refreshToken: REFRESH, expiresIn: 600 };
  // The fake store keeps the last registration's redirects, as the real one stores them.
  const store = { redirectUris: ['https://claude.ai/api/mcp/auth_callback'] };
  return {
    store,
    Redirect,
    CODE,
    TOKEN,
    REFRESH,
    CLIENT,
    oauth: {
      issueCode: vi.fn(async () => CODE),
      exchangeCode: vi.fn(async () => tokens),
      refresh: vi.fn(async () => tokens),
      revokeToken: vi.fn(async () => undefined),
      revokeGrantsOf: vi.fn(),
      registerClient: vi.fn(async (redirectUris: string[]) => {
        store.redirectUris = redirectUris;
        return CLIENT;
      }),
      findClient: vi.fn(async (id: string) =>
        id === CLIENT ? { client_id: CLIENT, redirect_uris: store.redirectUris } : null,
      ),
      findAccessToken: vi.fn(),
    },
  };
});
vi.mock('./env', () => ({ env: () => ({ AUTH_URL: 'https://app.credalent.example', OAUTH_TEST_CLIENT: 'on' }) }));
vi.mock('./auth', () => ({ getSessionUserId: async () => 'user-ayesha' }));
vi.mock('./db', () => ({ getDb: () => ({}) }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new h.Redirect(url);
  },
  notFound: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;404');
  },
  forbidden: () => {
    throw new Error('NEXT_HTTP_ERROR_FALLBACK;403');
  },
}));
vi.mock('@credalent/identity/composition', () => ({ createOAuth: () => h.oauth }));

const EMAIL = 'ap@example.com';
const VERIFIER = 'verifier-secret-0123456789-abcdefghijklmnopq';
const fields = {
  response_type: 'code',
  client_id: TEST_CLIENT.id,
  redirect_uri: TEST_CLIENT.redirect,
  code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
  code_challenge_method: 'S256',
  resource: 'https://app.credalent.example/api/mcp',
  state: 'state-1',
};

/** Posts the consent form and returns where the action sent the browser. */
async function decide(decision: 'allow' | 'deny', request: Record<string, string> = fields): Promise<URL> {
  const form = new FormData();
  for (const [name, value] of Object.entries(request)) form.set(name, value);
  form.set('decision', decision);
  try {
    await decideConsent(form);
  } catch (error) {
    if (error instanceof h.Redirect) return new URL(error.url);
    throw error;
  }
  throw new Error('no redirect');
}

const post = (path: string, contentType: string, body: string, address = '203.0.113.7') =>
  new Request(`https://app.credalent.example${path}`, {
    method: 'POST',
    headers: { 'content-type': contentType, 'x-forwarded-for': address },
    body,
  });
const tokenRequest = (contentType: string, body: string) => token(post('/oauth/token', contentType, body));
const form = (values: Record<string, string>) => new URLSearchParams(values).toString();
const registration = (uris: string[], address: string) =>
  register(post('/oauth/register', 'application/json', JSON.stringify({ redirect_uris: uris }), address));

let output: string[] = [];
beforeEach(() => {
  output = [];
  vi.clearAllMocks();
  h.store.redirectUris = ['https://claude.ai/api/mcp/auth_callback'];
  const capture = (chunk: unknown) => {
    output.push(String(chunk));
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(capture);
  vi.spyOn(process.stderr, 'write').mockImplementation(capture);
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void output.push(args.join(' ')));
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('the OAuth flow through its handlers', () => {
  // SAFETY: mutation check: added console.info(accessToken) to the token route -> this test failed
  it('Scenario: Nothing personal in logs or URLs: only the host callback carries the code, as OAuth requires', async () => {
    const started = await authorize(
      new Request(`https://app.credalent.example/oauth/authorize?${new URLSearchParams(fields)}`),
    );
    expect(started.status).toBe(303);
    const consent = started.headers.get('location') ?? '';
    expect(consent).toMatch(/^https:\/\/app\.credalent\.example\/oauth\/consent\?/);

    const callback = await decide('allow');
    expect(callback.origin + callback.pathname).toBe(TEST_CLIENT.redirect);
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      code: h.CODE,
      state: 'state-1',
      iss: 'https://app.credalent.example',
    });

    const issued = await tokenRequest(
      'application/x-www-form-urlencoded',
      new URLSearchParams({
        grant_type: 'authorization_code',
        code: h.CODE,
        client_id: TEST_CLIENT.id,
        redirect_uri: TEST_CLIENT.redirect,
        code_verifier: VERIFIER,
      }).toString(),
    );
    expect(issued.status).toBe(200);
    expect(await issued.json()).toEqual({
      access_token: h.TOKEN,
      token_type: 'Bearer',
      expires_in: 600,
      refresh_token: h.REFRESH,
    });

    for (const secret of [EMAIL, h.CODE, VERIFIER, h.TOKEN, h.REFRESH, 'user-ayesha']) {
      expect(output.join('\n')).not.toContain(secret);
      expect(consent).not.toContain(secret);
    }
  });

  // SAFETY: mutation check: issued the code before reading the decision in decideConsent -> this test failed
  it('Scenario: The person declines: the host receives access_denied and no grant is stored', async () => {
    const callback = await decide('deny');
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      error: 'access_denied',
      state: 'state-1',
      iss: 'https://app.credalent.example',
    });
    expect(h.oauth.issueCode).not.toHaveBeenCalled();
  });

  it('the token endpoint takes only a form-encoded body', async () => {
    const json = await tokenRequest('application/json', JSON.stringify({ grant_type: 'authorization_code' }));
    expect(json.status).toBe(400);
    expect(await json.json()).toEqual({ error: 'invalid_request' });
    expect(h.oauth.exchangeCode).not.toHaveBeenCalled();
  });

  it('Scenario: A refresh token rotates: the token endpoint takes a refresh token and answers new tokens, never cached', async () => {
    const refreshed = await tokenRequest(
      'application/x-www-form-urlencoded',
      form({ grant_type: 'refresh_token', refresh_token: h.REFRESH, client_id: TEST_CLIENT.id }),
    );
    expect(refreshed.status).toBe(200);
    expect(refreshed.headers.get('cache-control')).toBe('no-store');
    expect((await refreshed.json()).refresh_token).toBe(h.REFRESH);
    expect(h.oauth.refresh).toHaveBeenCalledWith({
      grant_type: 'refresh_token',
      refresh_token: h.REFRESH,
      client_id: TEST_CLIENT.id,
    });
    expect(h.oauth.exchangeCode).not.toHaveBeenCalled();
    expect(output.join('\n')).not.toContain(h.REFRESH);
  });

  it('Scenario: Revocation stops the token: /oauth/revoke takes the form-encoded token and answers 200', async () => {
    const revoked = await revoke(
      post(
        '/oauth/revoke',
        'application/x-www-form-urlencoded',
        form({ token: h.REFRESH, token_type_hint: 'refresh_token' }),
      ),
    );
    expect(revoked.status).toBe(200);
    expect(h.oauth.revokeToken).toHaveBeenCalledWith(h.REFRESH);
    expect((await revoke(post('/oauth/revoke', 'application/x-www-form-urlencoded', ''))).status).toBe(400);
  });

  it('a client registered here is accepted at the authorize endpoint with the redirect it registered', async () => {
    const created = await registration(['https://claude.ai/api/mcp/auth_callback'], '198.51.100.1');
    expect(created.status).toBe(201);
    const { client_id: clientId } = await created.json();
    expect(clientId).toBe(h.CLIENT);
    const ask = { ...fields, client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' };
    const started = await authorize(
      new Request(`https://app.credalent.example/oauth/authorize?${new URLSearchParams(ask)}`),
    );
    expect(started.status).toBe(303);
    expect(h.oauth.findClient).toHaveBeenCalledWith(h.CLIENT);
  });

  it('refuses an unlisted redirect at registration, storing nothing', async () => {
    const refused = await registration(['https://evil.credalent.example/cb'], '198.51.100.2');
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'invalid_redirect_uri' });
    expect(h.oauth.registerClient).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: removed the allowRegister check from the register route -> this test failed
  it('Scenario: Registration is rate-limited: the 21st from one address in an hour is 429 and stores nothing', async () => {
    for (let n = 0; n < 20; n += 1)
      expect((await registration(['https://claude.ai/api/mcp/auth_callback'], '198.51.100.9')).status).toBe(201);
    const refused = await registration(['https://claude.ai/api/mcp/auth_callback'], '198.51.100.9');
    expect(refused.status).toBe(429);
    expect(h.oauth.registerClient).toHaveBeenCalledTimes(20);
    expect((await registration(['https://claude.ai/api/mcp/auth_callback'], '198.51.100.10')).status).toBe(201);
  });

  // AIV-P1-254: Claude Code registers and authorizes with its loopback callback on a random port.
  it('Scenario: Claude Code connects on a random local port: the code returns to its callback, port kept', async () => {
    const LOOPBACK = 'http://localhost:53682/callback';
    const created = await registration([LOOPBACK], '198.51.100.3');
    expect(created.status).toBe(201);
    expect(h.oauth.registerClient).toHaveBeenCalledWith([LOOPBACK]);
    const ask = { ...fields, client_id: h.CLIENT, redirect_uri: LOOPBACK, state: 's-cc-1' };
    const started = await authorize(
      new Request(`https://app.credalent.example/oauth/authorize?${new URLSearchParams(ask)}`),
    );
    expect(started.status).toBe(303);

    const callback = await decide('allow', ask);
    expect(callback.origin + callback.pathname).toBe(LOOPBACK);
    expect(Object.fromEntries(callback.searchParams)).toEqual({
      code: h.CODE,
      state: 's-cc-1',
      iss: 'https://app.credalent.example',
    });

    const exchange = { grant_type: 'authorization_code', code: h.CODE, client_id: h.CLIENT, code_verifier: VERIFIER };
    const issued = await tokenRequest(
      'application/x-www-form-urlencoded',
      form({ ...exchange, redirect_uri: LOOPBACK }),
    );
    expect(issued.status).toBe(200);
    expect(h.oauth.exchangeCode).toHaveBeenCalledWith(expect.objectContaining({ redirect_uri: LOOPBACK }));
  });

  it('Scenario: Refusals carry the error code alone, and no log holds the redirect', async () => {
    const EVIL = 'http://localhost.evil.example:53682/callback';
    const registered = await registration([EVIL], '198.51.100.4');
    expect(await registered.json()).toEqual({ error: 'invalid_redirect_uri' });
    const ask = { ...fields, client_id: h.CLIENT, redirect_uri: EVIL };
    const refused = await authorize(
      new Request(`https://app.credalent.example/oauth/authorize?${new URLSearchParams(ask)}`),
    );
    expect(refused.status).toBe(400);
    expect(refused.headers.get('location')).toBeNull();
    expect(await refused.json()).toEqual({ error: 'invalid_request' });
    expect(h.oauth.registerClient).not.toHaveBeenCalled();
    expect(output.join('\n')).not.toContain('evil.example');
  });

  it('Scenario: Refusals carry the error code alone: a token exchange on another loopback port', async () => {
    // The module refuses another port (tests/integration/src/oauth.test.ts); here, what the endpoint answers and logs.
    h.oauth.exchangeCode.mockRejectedValueOnce(new OAuthError('invalid_grant'));
    const refused = await tokenRequest(
      'application/x-www-form-urlencoded',
      form({
        grant_type: 'authorization_code',
        code: h.CODE,
        client_id: h.CLIENT,
        redirect_uri: 'http://localhost:53683/callback',
        code_verifier: VERIFIER,
      }),
    );
    expect(refused.status).toBe(400);
    const body = await refused.text();
    expect(JSON.parse(body)).toEqual({ error: 'invalid_grant' });
    for (const secret of ['53683', h.CODE, VERIFIER]) {
      expect(body).not.toContain(secret);
      expect(output.join('\n')).not.toContain(secret);
    }
  });
});
