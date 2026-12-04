import { createHash } from 'node:crypto';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import { expectAccessibleInBothThemes } from './a11y.ts';
import { signIn, test } from './auth.ts';

// AIV-P1-224 and AIV-P1-225: Credalent's authorization server for MCP clients, end to end with the stand-in client (OAUTH_TEST_CLIENT,
// apps/web/src/server/oauth.ts): its callback on client.credalent.example is intercepted here, never reached. The
// module rules (single use, revocation, PKCE) are mutation-checked in tests/integration/src/oauth.test.ts and the
// request rules in modules/identity/src/domain/oauth.test.ts; a metadata document over the size limit is
// apps/web/src/server/oauth.test.ts, since the stand-in client's document is not fetched.

const CLIENT_ID = 'https://client.credalent.example/oauth/metadata.json';
const CALLBACK = 'https://client.credalent.example/callback';
const VERIFIER = 'e2e-verifier-0123456789-abcdefghijklmnopqrstuvwxyz';

const authorizeUrl = (baseURL: string, change: Record<string, string | null> = {}) => {
  const params: Record<string, string | null> = {
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${baseURL}/api/mcp`,
    state: 'state-e2e',
    ...change,
  };
  const query = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => e[1] !== null));
  return `/oauth/authorize?${query}`;
};

/** Answers the stand-in client's callback with a blank page and returns the URL the browser was sent to. */
async function callbackAfter(page: Page, act: () => Promise<void>): Promise<URL> {
  await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'callback' }));
  const [request] = await Promise.all([page.waitForRequest(`${CALLBACK}**`), act()]);
  return new URL(request.url());
}

const token = (request: APIRequestContext, code: string) =>
  request.post('/oauth/token', {
    form: {
      grant_type: 'authorization_code',
      code,
      client_id: CLIENT_ID,
      redirect_uri: CALLBACK,
      code_verifier: VERIFIER,
    },
  });

test('Scenario: Discovery metadata describes the resource and the server', async ({ request, baseURL }) => {
  for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/mcp']) {
    const resource = await request.get(path);
    expect(resource.status()).toBe(200);
    expect(await resource.json()).toMatchObject({ resource: `${baseURL}/api/mcp`, authorization_servers: [baseURL] });
  }
  const server = await (await request.get('/.well-known/oauth-authorization-server')).json();
  expect(server).toMatchObject({
    issuer: baseURL,
    authorization_endpoint: `${baseURL}/oauth/authorize`,
    token_endpoint: `${baseURL}/oauth/token`,
    revocation_endpoint: `${baseURL}/oauth/revoke`,
    registration_endpoint: `${baseURL}/oauth/register`,
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  });
});

test('Scenario: Signing in goes through Entra External ID first, then the person allows the client', async ({
  page,
  request,
  baseURL,
}) => {
  await page.goto(authorizeUrl(baseURL ?? ''));
  await expect(page).toHaveURL(/\/sign-in\?next=%2Foauth%2Fconsent/);
  await signIn(page, { email: 'ap@example.com', name: 'Ayesha Perera' });
  await expect(
    page.getByRole('heading', { level: 1, name: 'Allow Test client to use Credalent as you?' }),
  ).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Test client cannot' })).toBeVisible();
  await expectAccessibleInBothThemes(page);

  // Keyboard path: the primary action is a real button that Enter submits.
  const callback = await callbackAfter(page, async () => {
    // Tab from the top of the page, so the focus order reaches it.
    const allow = page.getByRole('button', { name: 'Allow' });
    for (let presses = 0; presses < 20 && !(await allow.evaluate((el) => el === document.activeElement)); presses++)
      await page.keyboard.press('Tab');
    await expect(allow).toBeFocused();
    await page.keyboard.press('Enter');
  });
  expect(callback.searchParams.get('state')).toBe('state-e2e');
  expect(callback.searchParams.get('iss')).toBe(baseURL);
  const code = callback.searchParams.get('code') ?? '';
  expect(code).not.toBe('');

  const issued = await token(request, code);
  expect(issued.status()).toBe(200);
  expect(issued.headers()['cache-control']).toBe('no-store');
  const body = await issued.json();
  expect(body).toMatchObject({ token_type: 'Bearer', expires_in: 600 });
  // Opaque: the token carries nothing, so no email, name or workspace can be read from it.
  expect(body.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);

  // Scenario: A refresh token rotates (AIV-P1-225).
  const refresh = (refreshToken: string) =>
    request.post('/oauth/token', {
      form: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT_ID },
    });
  const rotated = await refresh(body.refresh_token);
  expect(rotated.status()).toBe(200);
  const next = await rotated.json();
  expect(next.refresh_token).not.toBe(body.refresh_token);

  // Scenario: A code is used once: presenting it again also cuts the refresh token issued from it.
  const again = await token(request, code);
  expect(again.status()).toBe(400);
  expect(await again.json()).toEqual({ error: 'invalid_grant' });
  const cut = await refresh(next.refresh_token);
  expect(cut.status()).toBe(400);
  expect(await cut.json()).toEqual({ error: 'invalid_grant' });

  // Scenario: Revocation stops the token: /oauth/revoke answers 200 (RFC 7009); the module scenarios are integration.
  expect((await request.post('/oauth/revoke', { form: { token: next.refresh_token } })).status()).toBe(200);
});

test('Scenario: The person declines', async ({ recruiter: page, baseURL }) => {
  await page.goto(authorizeUrl(baseURL ?? ''));
  await expect(
    page.getByRole('heading', { level: 1, name: 'Allow Test client to use Credalent as you?' }),
  ).toBeVisible();
  const callback = await callbackAfter(page, () => page.getByRole('button', { name: 'Cancel' }).click());
  expect(callback.searchParams.get('error')).toBe('access_denied');
  expect(callback.searchParams.get('state')).toBe('state-e2e');
  expect(callback.searchParams.get('iss')).toBe(baseURL);
  expect(callback.searchParams.has('code')).toBe(false);
});

test('Scenario Outline: A request that breaks the rules is refused', async ({ request, baseURL }) => {
  const faults: [Record<string, string | null>, string][] = [
    [{ redirect_uri: 'https://evil.credalent.example/callback' }, 'invalid_request'],
    [{ code_challenge_method: 'plain' }, 'invalid_request'],
    [{ code_challenge: null }, 'invalid_request'],
    [{ resource: `${baseURL}/api/other` }, 'invalid_target'],
  ];
  for (const [change, error] of faults) {
    const response = await request.get(authorizeUrl(baseURL ?? '', change), { maxRedirects: 0 });
    expect(response.status()).toBe(400);
    expect(await response.json()).toEqual({ error });
  }
});
