import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as authorize } from '../app/oauth/authorize/route';
import { POST as token } from '../app/oauth/token/route';
import { decideConsent } from '../features/oauth-consent/services/decideConsent';
import { TEST_CLIENT } from './oauth';

// AIV-P1-224: the authorize, consent and token handlers end to end, with the store faked (the store itself is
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
  return {
    Redirect,
    CODE,
    TOKEN,
    oauth: {
      issueCode: vi.fn(async () => CODE),
      exchangeCode: vi.fn(async () => ({ accessToken: TOKEN, expiresIn: 600 })),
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
async function decide(decision: 'allow' | 'deny'): Promise<URL> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  form.set('decision', decision);
  try {
    await decideConsent(form);
  } catch (error) {
    if (error instanceof h.Redirect) return new URL(error.url);
    throw error;
  }
  throw new Error('no redirect');
}

const tokenRequest = (contentType: string, body: string) =>
  token(
    new Request('https://app.credalent.example/oauth/token', {
      method: 'POST',
      headers: { 'content-type': contentType },
      body,
    }),
  );

let output: string[] = [];
beforeEach(() => {
  output = [];
  vi.clearAllMocks();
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
    expect((await issued.json()).access_token).toBe(h.TOKEN);

    for (const secret of [EMAIL, h.CODE, VERIFIER, h.TOKEN, 'user-ayesha']) {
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
});
