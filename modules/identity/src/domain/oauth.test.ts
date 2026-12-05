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

it('sha256 is the S256 challenge of RFC 7636 appendix B', () => {
  expect(sha256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});

// AIV-P1-254: Claude Code's loopback callbacks (RFC 8252 section 7.3) on any port; every other redirect stays exact https.
describe('Scenario Outline: Loopback callbacks are accepted on any port', () => {
  it.each([
    'http://localhost:53682/callback',
    'http://127.0.0.1:33418/callback',
    'http://localhost/callback',
    'http://127.0.0.1:65535/callback',
  ])('%s registers, authorizes for its client, and the consent names no client', (uri) => {
    expect(parseRegistration({ redirect_uris: [uri] }, server)).toEqual([uri]);
    const request = { ...valid, client_id: 'c'.repeat(43), redirect_uri: uri };
    expect(checkAuthorizeRequest(request, server).clientName).toBeNull();
    expect(refusal(() => checkClientMetadata({ client_id: request.client_id, redirect_uris: [uri] }, request))).toBe(
      'accepted',
    );
  });
});

describe('Scenario Outline: Every other redirect is refused', () => {
  it.each([
    // SAFETY: mutation check: loopback path widened to any path (\/callback -> \/[^?#]*) -> this row and the next failed
    'http://localhost:53682/other',
    'http://localhost:53682/callback/',
    'http://localhost:53682/callback?next=x',
    // SAFETY: mutation check: loopback host widened to any host ((localhost|127\.0\.0\.1) -> [^/:]+) -> this row and the
    // next five failed
    'http://localhost.evil.example:53682/callback',
    'http://localhost@evil.example/callback',
    'http://127.0.0.1.evil.example/callback',
    'http://client.credalent.example/callback',
    // SAFETY: mutation check: loopback scheme widened to https? -> this row and the next failed
    'https://localhost/callback',
    'https://127.0.0.1:8443/callback',
    'http://[::1]:53682/callback',
    // SAFETY: mutation check: matched a parsed URL's protocol, hostname and pathname instead of the raw string -> this
    // row, the next two and the ":0" row failed
    'http://127.1:53682/callback',
    'http://LOCALHOST:53682/callback',
    'http://localhost:080/callback',
    'http://localhost:0/callback',
    // SAFETY: mutation check: dropped the port range check (Number(port) <= 65535) -> this row failed
    'http://localhost:65536/callback',
    'http://claude.ai/api/mcp/auth_callback',
    'https://claude.ai:8443/api/mcp/auth_callback',
    'https://claude.ai/api/mcp/auth_callback/',
    // SAFETY: mutation check: put back the bracket lookup server.redirects[uri] in clientNameOf -> this row and the next
    // two failed
    'constructor',
    '__proto__',
    'toString',
  ])('%s is refused at registration and at authorize', (uri) => {
    expect(refusal(() => parseRegistration({ redirect_uris: [uri] }, server))).toBe('invalid_redirect_uri');
    expect(refusal(() => checkAuthorizeRequest({ ...valid, redirect_uri: uri }, server))).toBe('invalid_request');
  });
});

describe('Scenario: A registered loopback client may come back on another port, never another host', () => {
  const registered = { client_id: 'c'.repeat(43), redirect_uris: ['http://localhost:53682/callback'] };
  const at = (redirect_uri: string) => refusal(() => checkClientMetadata(registered, { ...registered, redirect_uri }));

  it('accepts the same host and path on another port, or with no port', () => {
    expect(at('http://localhost:41000/callback')).toBe('accepted');
    expect(at('http://localhost/callback')).toBe('accepted');
  });

  // SAFETY: mutation check: compared any two loopback hosts as equal (loopbackHost(uri) !== null) -> this test failed
  it('refuses 127.0.0.1 for a client registered on localhost, and a host callback for a loopback client', () => {
    expect(at('http://127.0.0.1:53682/callback')).toBe('invalid_client');
    expect(at('https://claude.ai/api/mcp/auth_callback')).toBe('invalid_client');
  });

  it('keeps a host callback exact: no other port for a client that lists one', () => {
    const claude = { client_id: valid.client_id, redirect_uris: [valid.redirect_uri] };
    const request = { client_id: valid.client_id, redirect_uri: 'https://claude.ai:8443/api/mcp/auth_callback' };
    expect(refusal(() => checkClientMetadata(claude, request))).toBe('invalid_client');
  });
});
