import { describe, expect, it } from 'vitest';
import {
  checkAuthorizeRequest,
  checkClientMetadata,
  HOST_REDIRECTS,
  OAuthError,
  parseRegistration,
  parseRevokeRequest,
  parseTokenRequest,
  sha256,
} from './oauth.ts';

// AIV-P1-224 and AIV-P1-225: the authorize, token, revocation and registration request rules of Credalent's
// authorization server.

const server = {
  issuer: 'https://app.credalent.example',
  resource: 'https://app.credalent.example/api/mcp',
  redirects: HOST_REDIRECTS,
};
const verifier = 'a'.repeat(43);
const valid = {
  response_type: 'code',
  client_id: 'https://claude.ai/oauth/client-metadata.json',
  redirect_uri: 'https://claude.ai/api/mcp/auth_callback',
  code_challenge: sha256(verifier),
  code_challenge_method: 'S256',
  resource: server.resource,
  state: 'xyz',
};
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof OAuthError ? error.code : error;
  }
  return 'accepted';
};

describe('checkAuthorizeRequest', () => {
  it('accepts a host request and names the client from its redirect, never from the request', () => {
    expect(checkAuthorizeRequest(valid, server).clientName).toBe('Claude');
    expect(
      checkAuthorizeRequest({ ...valid, redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect' }, server)
        .clientName,
    ).toBe('ChatGPT');
  });

  it.each([
    // SAFETY: mutation check: skipped the redirect allowlist lookup -> this case failed
    ['a redirect_uri not on the allowlist', { redirect_uri: 'https://evil.credalent.example/cb' }, 'invalid_request'],
    // SAFETY: mutation check: widened code_challenge_method to S256 or plain -> this case failed
    ['code_challenge_method "plain"', { code_challenge_method: 'plain' }, 'invalid_request'],
    // SAFETY: mutation check: made code_challenge optional -> this case failed
    ['no code_challenge', { code_challenge: undefined }, 'invalid_request'],
    // SAFETY: mutation check: removed the resource comparison -> this case failed
    [
      'a resource other than the MCP endpoint',
      { resource: 'https://app.credalent.example/api/other' },
      'invalid_target',
    ],
    [
      'a client_id that is not an https URL with a path',
      { client_id: 'http://claude.ai/meta.json' },
      'invalid_request',
    ],
    ['a response_type other than code', { response_type: 'token' }, 'invalid_request'],
  ])('refuses %s', (_fault, change, code) => {
    expect(refusal(() => checkAuthorizeRequest({ ...valid, ...change }, server))).toBe(code);
  });
});

describe('checkClientMetadata', () => {
  const document = { client_id: valid.client_id, client_name: 'Claude', redirect_uris: [valid.redirect_uri] };

  it('accepts a document that names itself and lists the redirect', () => {
    expect(refusal(() => checkClientMetadata(document, valid))).toBe('accepted');
  });

  // ChatGPT's production document (https://chatgpt.com/oauth/client.json, 5 Dec 2026), trimmed to the checked fields:
  // it prefers private_key_jwt but supports none, and the overlap with this server's methods is none. A regression test:
  // requiring the singular field to be 'none' again fails it.
  it("accepts ChatGPT's document, which supports none beside the private_key_jwt it prefers", () => {
    const chatgpt = {
      client_id: 'https://chatgpt.com/oauth/client.json',
      redirect_uris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'],
    };
    const request = {
      client_id: chatgpt.client_id,
      redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect',
    };
    expect(refusal(() => checkClientMetadata(chatgpt, request))).toBe('accepted');
  });

  // SAFETY: mutation check: accepted any supported-methods list (dropped many.includes('none')) -> the "supports only
  // methods this server does not take" and "supports no method at all" rows failed
  it.each([
    ['names another client', { ...document, client_id: 'https://claude.ai/other.json' }],
    ['does not list the redirect', { ...document, redirect_uris: ['https://claude.ai/elsewhere'] }],
    ['asks for a client secret', { ...document, token_endpoint_auth_method: 'client_secret_basic' }],
    [
      'supports only methods this server does not take',
      { ...document, token_endpoint_auth_methods_supported: ['private_key_jwt', 'client_secret_basic'] },
    ],
    ['supports no method at all', { ...document, token_endpoint_auth_methods_supported: [] }],
    ['is not a metadata document', 'not json'],
  ])('refuses a document that %s', (_fault, bad) => {
    expect(refusal(() => checkClientMetadata(bad, valid))).toBe('invalid_client');
  });
});

describe('parseTokenRequest', () => {
  const token = {
    grant_type: 'authorization_code',
    code: 'c',
    redirect_uri: valid.redirect_uri,
    client_id: valid.client_id,
    code_verifier: verifier,
  };

  it('accepts an authorization code request', () => {
    expect(parseTokenRequest(token)).toMatchObject({ code_verifier: verifier });
  });

  it('accepts a refresh token request, and refuses one without its token', () => {
    const refresh = { grant_type: 'refresh_token', refresh_token: 'r', client_id: valid.client_id, scope: 'mcp' };
    expect(parseTokenRequest(refresh)).toEqual({
      grant_type: 'refresh_token',
      refresh_token: 'r',
      client_id: valid.client_id,
    });
    expect(refusal(() => parseTokenRequest({ ...refresh, refresh_token: '' }))).toBe('invalid_request');
  });

  it('refuses another grant type, and a verifier outside RFC 7636', () => {
    expect(refusal(() => parseTokenRequest({ ...token, grant_type: 'password' }))).toBe('unsupported_grant_type');
    expect(refusal(() => parseTokenRequest({ ...token, code_verifier: 'short' }))).toBe('invalid_request');
  });
});

describe('checkAuthorizeRequest with a registered client', () => {
  it('accepts the opaque id this server gave a client, and nothing else that is not an https URL', () => {
    expect(checkAuthorizeRequest({ ...valid, client_id: 'c'.repeat(43) }, server).client_id).toBe('c'.repeat(43));
    expect(refusal(() => checkAuthorizeRequest({ ...valid, client_id: 'not a client' }, server))).toBe(
      'invalid_request',
    );
  });
});

describe('parseRevokeRequest', () => {
  it('takes the token, and refuses a request without one', () => {
    expect(parseRevokeRequest({ token: 't', token_type_hint: 'refresh_token' })).toBe('t');
    expect(refusal(() => parseRevokeRequest({}))).toBe('invalid_request');
  });
});

describe('Scenario Outline: Dynamic registration accepts only allowlisted redirects', () => {
  it.each([
    ['https://claude.ai/api/mcp/auth_callback', 'accepted'],
    ['https://chatgpt.com/connector_platform_oauth_redirect', 'accepted'],
    // SAFETY: mutation check: dropped the allowlist check in parseRegistration -> this case failed
    ['https://evil.credalent.example/cb', 'invalid_redirect_uri'],
    ['__proto__', 'invalid_redirect_uri'],
  ])('registering redirect_uris [%s] is %s', (uri, result) => {
    expect(refusal(() => parseRegistration({ redirect_uris: [uri], client_name: 'Claude' }, server))).toBe(result);
  });

  it('refuses a listed redirect beside an unlisted one, and metadata asking for a client secret', () => {
    const both = ['https://claude.ai/api/mcp/auth_callback', 'https://evil.credalent.example/cb'];
    expect(refusal(() => parseRegistration({ redirect_uris: both }, server))).toBe('invalid_redirect_uri');
    expect(
      refusal(() =>
        parseRegistration(
          { redirect_uris: [valid.redirect_uri], token_endpoint_auth_method: 'client_secret_basic' },
          server,
        ),
      ),
    ).toBe('invalid_client_metadata');
  });
});

// AIV-P1-254: Claude Code's loopback callbacks (RFC 8252 section 7.3) on any port; every other redirect stays exact https.
describe('Scenario Outline: Loopback callbacks are accepted on any port', () => {
  it.each([
    'http://localhost:53682/callback',
    'http://127.0.0.1:33418/callback',
    'http://localhost/callback',
    'http://127.0.0.1:65535/callback',
    'http://localhost:1/callback',
  ])('%s registers, and its authorize request is accepted with no client name', (redirect) => {
    expect(parseRegistration({ redirect_uris: [redirect] }, server)).toEqual([redirect]);
    const request = { ...valid, client_id: 'c'.repeat(43), redirect_uri: redirect };
    expect(checkAuthorizeRequest(request, server).clientName).toBeNull();
    const registered = { client_id: request.client_id, redirect_uris: [redirect] };
    expect(refusal(() => checkClientMetadata(registered, request))).toBe('accepted');
  });
});

describe('Scenario Outline: Every other redirect is refused', () => {
  it.each([
    // SAFETY: mutation check: widened the matcher's path to any path (\/[^?#]*) -> this row failed
    ['http://localhost:53682/other', 'another path'],
    ['http://localhost:53682/callback/', 'trailing slash'],
    ['http://localhost:53682/callback?next=x', 'a query'],
    ['http://localhost:53682/callback#x', 'a fragment'],
    ['http://localhost:53682/callback\n', 'a trailing newline'],
    // SAFETY: mutation check: widened the matcher's host to any host ([^/:]+) -> this row failed
    ['http://localhost.evil.example:53682/callback', 'not a loopback host'],
    // SAFETY: mutation check: widened the matcher's host to any host but a slash ([^/]+) -> this row failed
    ['http://localhost@evil.example/callback', 'credentials before another host'],
    ['http://user@localhost:53682/callback', 'credentials before localhost'],
    ['http://127.0.0.1.evil.example/callback', 'not a loopback host'],
    ['http://client.credalent.example/callback', 'http on a host that is not loopback'],
    // SAFETY: mutation check: let the matcher take https too (https?) -> this row failed
    ['https://localhost/callback', 'loopback is http only'],
    ['https://127.0.0.1:8443/callback', 'loopback is http only'],
    ['http://[::1]:53682/callback', 'IPv6 loopback is not allowed'],
    // SAFETY: mutation check: matched a parsed, normalised URL (URL.parse hostname and pathname) -> this row, the
    // LOCALHOST, port 0, leading-zero, empty-port and trailing-newline rows failed
    ['http://127.1:53682/callback', 'not written as 127.0.0.1'],
    ['http://LOCALHOST:53682/callback', 'not written in lower case'],
    ['http://localhost:0/callback', 'port out of range'],
    // SAFETY: mutation check: dropped the port's 65535 limit -> this row failed
    ['http://localhost:65536/callback', 'port out of range'],
    ['http://localhost:053682/callback', 'a leading zero'],
    ['http://localhost:/callback', 'an empty port'],
    ['http://claude.ai/api/mcp/auth_callback', 'a host callback is https only'],
    ['https://claude.ai:8443/api/mcp/auth_callback', 'a host callback is exact, no port'],
    ['https://claude.ai/api/mcp/auth_callback/', 'a host callback is exact, no trailing slash'],
    // SAFETY: mutation check: put back the bracket lookup server.redirects[redirect_uri] -> this row failed
    ['constructor', 'an inherited key is not an allowed URI'],
    ['__proto__', 'an inherited key is not an allowed URI'],
  ])('%s (%s) is refused at registration and at the authorize endpoint', (redirect) => {
    expect(refusal(() => parseRegistration({ redirect_uris: [redirect] }, server))).toBe('invalid_redirect_uri');
    expect(refusal(() => checkAuthorizeRequest({ ...valid, redirect_uri: redirect }, server))).toBe('invalid_request');
  });
});

describe('Scenario: A registered loopback client may come back on another port, never another host', () => {
  const registered = { client_id: 'c'.repeat(43), redirect_uris: ['http://localhost:53682/callback'] };
  const request = (redirect: string) => ({ client_id: registered.client_id, redirect_uri: redirect });

  it('matches the registered callback on another port', () => {
    expect(refusal(() => checkClientMetadata(registered, request('http://localhost:41000/callback')))).toBe('accepted');
    expect(refusal(() => checkClientMetadata(registered, request('http://localhost/callback')))).toBe('accepted');
  });

  // SAFETY: mutation check: matched any two loopback callbacks (dropped the host comparison) -> this test failed
  it('refuses 127.0.0.1 for a client that registered localhost, and a host callback it did not list', () => {
    expect(refusal(() => checkClientMetadata(registered, request('http://127.0.0.1:53682/callback')))).toBe(
      'invalid_client',
    );
    expect(refusal(() => checkClientMetadata(registered, request(valid.redirect_uri)))).toBe('invalid_client');
    const host = { client_id: registered.client_id, redirect_uris: [valid.redirect_uri] };
    expect(refusal(() => checkClientMetadata(host, request('http://localhost:53682/callback')))).toBe('invalid_client');
  });
});

it('sha256 is the S256 challenge of RFC 7636 appendix B', () => {
  expect(sha256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});
