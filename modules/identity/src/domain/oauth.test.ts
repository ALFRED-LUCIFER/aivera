import { describe, expect, it } from 'vitest';
import {
  checkAuthorizeRequest,
  checkClientMetadata,
  HOST_REDIRECTS,
  OAuthError,
  parseTokenRequest,
  sha256,
} from './oauth.ts';

// AIV-P1-224: the authorize and token request rules of Credalent's authorization server.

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

  it.each([
    ['names another client', { ...document, client_id: 'https://claude.ai/other.json' }],
    ['does not list the redirect', { ...document, redirect_uris: ['https://claude.ai/elsewhere'] }],
    ['asks for a client secret', { ...document, token_endpoint_auth_method: 'client_secret_basic' }],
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
    expect(parseTokenRequest(token).code_verifier).toBe(verifier);
  });

  it('refuses another grant type, and a verifier outside RFC 7636', () => {
    expect(refusal(() => parseTokenRequest({ ...token, grant_type: 'password' }))).toBe('unsupported_grant_type');
    expect(refusal(() => parseTokenRequest({ ...token, code_verifier: 'short' }))).toBe('invalid_request');
  });
});

it('sha256 is the S256 challenge of RFC 7636 appendix B', () => {
  expect(sha256('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});
