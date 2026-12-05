import { createHash } from 'node:crypto';
import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db/client';
import { createWorkspaces } from '@credalent/workspaces/composition';
import {
  discoverOAuthServerInfo,
  exchangeAuthorization,
  refreshAuthorization,
  startAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { InvalidGrantError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { sql } from 'drizzle-orm';
import { databaseUrl } from '../playwright.config.ts';
import { signIn } from './auth.ts';
import { expect, test } from './csp.ts';
import { approvedWorkspace } from './workspaces.ts';

// AIV-P1-249: the connector's recruiter journey as ChatGPT and Claude drive it, with the MCP SDK's own client and OAuth
// helpers against /api/mcp. This slice: the host-requirements check, OAuth and the first tools. The stand-in client
// (OAUTH_TEST_CLIENT, server/oauth.ts) is a CIMD client whose callback is intercepted, never reached; oauth.spec.ts
// covers consent, decline and the refused requests in detail.
// Not in this slice yet (#911 stays open): the first run, create_job_draft's preview and confirm with the
// no-confirmationId check, get_cv_upload_link's upload, get_ranking and get_candidate_evidence (their tools are on
// main), then get_job_progress, request_evidence, choose_for_interview, schedule_interview and
// send_interview_invitation as their tools land.

const CLIENT_ID = 'https://client.credalent.example/oauth/metadata.json';
const CALLBACK = 'https://client.credalent.example/callback';
const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const CLAUDE = 'https://claude.ai/api/mcp/auth_callback';
const clientInformation = { client_id: CLIENT_ID };

/** Claude's limit: a host gives up on an answer after 10 s. */
async function within10s<T>(act: () => Promise<T>): Promise<T> {
  const started = performance.now();
  const result = await act();
  expect(performance.now() - started).toBeLessThan(10_000);
  return result;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TIME = /\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g;

/**
 * Fails when a tool result, its structured content or its text, holds an email address, a phone number or a meeting
 * link (AGENTS.md 1.2, ADR-021). Ids and ISO times are removed first: their digit runs are not phone numbers.
 */
// The planted CV sentence joins these checks with the get_cv_upload_link step.
function expectNoContactData(result: unknown) {
  const text = JSON.stringify(result).replace(UUID, '').replace(ISO_TIME, '');
  expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.-]+/);
  expect(text).not.toMatch(/\+?\d(?:[\s().-]?\d){7,}/);
  expect(text).not.toMatch(/teams\.microsoft\.com|teams\.live\.com|meet\.google\.com|zoom\.us/i);
}

/** Every tool call of the journey: within the hosts' limit, and nothing a host may not see. */
async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await within10s(() => client.callTool({ name, arguments: args }));
  expectNoContactData(result);
  return result;
}

/** Discovery as the SDK does it, from the MCP URL: its schemas parse both documents, as a host's would. */
async function discover(mcpUrl: URL) {
  const { authorizationServerUrl, authorizationServerMetadata, resourceMetadata } =
    await discoverOAuthServerInfo(mcpUrl);
  if (!authorizationServerMetadata || !resourceMetadata) throw new Error('No OAuth metadata found');
  return { authorizationServerUrl, metadata: authorizationServerMetadata, resourceMetadata };
}

/** The workspace admin turns ChatGPT and Claude on, through the composition root as seed.ts writes the cast. */
async function turnConnectorOn(workspaceId: string, adminId: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const workspaces = createWorkspaces(db, createAudit(db));
    await workspaces.withWorkspace({ userId: adminId }, workspaceId, (ctx) =>
      workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked for it' }),
    );
  } finally {
    await db.$client.end();
  }
}

/** The resource an access token was issued for: tokens are opaque, so its audience is the grant's stored resource. */
async function audienceOf(accessToken: string) {
  const db = createDb(databaseUrl, { max: 1 });
  try {
    const hash = createHash('sha256').update(accessToken).digest('base64url');
    const [grant] = await db.execute<{ resource: string }>(
      sql`select resource from identity.oauth_grant where access_token_hash = ${hash}`,
    );
    return grant?.resource;
  } finally {
    await db.$client.end();
  }
}

test.describe('Host requirements', () => {
  test('Scenario: Host requirements hold', async ({ request, baseURL }) => {
    const mcpUrl = new URL('/api/mcp', baseURL);

    const { authorizationServerUrl, metadata, resourceMetadata } = await discover(mcpUrl);
    expect(resourceMetadata).toMatchObject({ resource: mcpUrl.href, authorization_servers: [baseURL] });
    expect(await (await request.get('/.well-known/oauth-protected-resource')).json()).toEqual(resourceMetadata);
    expect(metadata).toMatchObject({
      issuer: baseURL,
      authorization_endpoint: `${baseURL}/oauth/authorize`,
      token_endpoint: `${baseURL}/oauth/token`,
      registration_endpoint: `${baseURL}/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
      client_id_metadata_document_supported: true,
    });

    // An unauthenticated initialize starts the host's OAuth flow (RFC 9728).
    const initialize = await request.post('/api/mcp', {
      headers: { Accept: 'application/json, text/event-stream' },
      data: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } },
      },
    });
    expect(initialize.status()).toBe(401);
    expect(initialize.headers()['www-authenticate']).toBe(
      `Bearer resource_metadata="${baseURL}/.well-known/oauth-protected-resource/api/mcp"`,
    );

    // Both hosts' production callbacks are accepted, through a registered client (RFC 7591), up to the consent page; the
    // real host is never reached. A host's CIMD document is fetched from the internet, so it is not used here.
    const authorize = async (client_id: string, redirectUrl: string) => {
      const { authorizationUrl } = await startAuthorization(authorizationServerUrl, {
        metadata,
        clientInformation: { client_id },
        redirectUrl,
        resource: mcpUrl.href,
      });
      return request.get(authorizationUrl.href, { maxRedirects: 0 });
    };
    for (const redirect of [CHATGPT, CLAUDE]) {
      const registered = await request.post('/oauth/register', { data: { redirect_uris: [redirect] } });
      expect(registered.status()).toBe(201);
      const accepted = await authorize((await registered.json()).client_id, redirect);
      expect(accepted.status()).toBe(303);
      expect(accepted.headers()['location']).toContain(`${baseURL}/oauth/consent?`);
    }
    const evil = 'https://evil.credalent.example/cb';
    const unlisted = await request.post('/oauth/register', { data: { redirect_uris: [evil] } });
    expect(unlisted.status()).toBe(400);
    expect(await unlisted.json()).toEqual({ error: 'invalid_redirect_uri' });
    const refused = await authorize(CLIENT_ID, evil);
    expect(refused.status()).toBe(400);
    expect(await refused.json()).toEqual({ error: 'invalid_request' });

    // The token endpoint answers within 10 s. The first request compiles the route under `next dev`, as a deployed
    // build never does, so the second is timed.
    const exchange = () =>
      request.post('/oauth/token', {
        form: {
          grant_type: 'authorization_code',
          code: 'not-a-code',
          client_id: CLIENT_ID,
          redirect_uri: CALLBACK,
          code_verifier: 'e2e-verifier-0123456789-abcdefghijklmnopqrstuvwxyz',
        },
      });
    await exchange();
    const answered = await within10s(exchange);
    expect(answered.status()).toBe(400);
    expect(await answered.json()).toEqual({ error: 'invalid_grant' });
  });
});

test.describe('Journey', () => {
  test('Scenario: OAuth as the hosts do it, then the connector answers as the admin', async ({ page, baseURL }) => {
    // The checker can fail: each kind of contact detail trips it.
    for (const leak of ['ap@example.com', '+971 50 123 4567', 'https://teams.microsoft.com/l/meetup-join/x'])
      expect(() => expectNoContactData({ content: [{ type: 'text', text: leak }] })).toThrow();

    // Base 36: a decimal stamp in the workspace name would read as a phone number to the checker.
    const stamp = Date.now().toString(36);
    const email = `ap+mcp-${stamp}@example.com`;
    const workspace = `Meridian Talent ${stamp}`;
    const { workspaceId, creatorUserId } = await approvedWorkspace(email, workspace);
    await turnConnectorOn(workspaceId, creatorUserId);

    const mcpUrl = new URL('/api/mcp', baseURL);
    const { authorizationServerUrl, metadata, resourceMetadata } = await discover(mcpUrl);
    const { resource } = resourceMetadata;
    expect(resource).toBe(mcpUrl.href);

    const { authorizationUrl, codeVerifier } = await startAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      redirectUrl: CALLBACK,
      state: 'state-mcp',
      resource,
    });
    expect(authorizationUrl.searchParams.get('code_challenge_method')).toBe('S256');

    // The recruiter signs in through the mocked tenant behind the authorization server, then allows the client.
    await page.goto(authorizationUrl.href);
    await signIn(page, { email, name: 'Ayesha Perera' });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Allow Test client to use Credalent as you?' }),
    ).toBeVisible();
    await page.route(`${CALLBACK}**`, (route) => route.fulfill({ body: 'callback' }));
    const [sent] = await Promise.all([
      page.waitForRequest(`${CALLBACK}**`),
      page.getByRole('button', { name: 'Allow' }).click(),
    ]);
    const callback = new URL(sent.url());
    expect(callback.searchParams.get('state')).toBe('state-mcp');
    // SAFETY: mutation check: dropped iss from the authorization response -> "Scenario: OAuth as the hosts do it, then the connector answers as the admin" failed
    expect(callback.searchParams.get('iss')).toBe(metadata.issuer);

    const tokens = await exchangeAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      authorizationCode: callback.searchParams.get('code') ?? '',
      codeVerifier,
      redirectUri: CALLBACK,
      resource,
    });
    // Opaque, not a JWT: its audience is the resource it was issued for, held server-side.
    expect(tokens.access_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await audienceOf(tokens.access_token)).toBe(resource);

    // A refresh rotates the refresh token; the host carries on with the new pair.
    const refreshed = await refreshAuthorization(authorizationServerUrl, {
      metadata,
      clientInformation,
      refreshToken: tokens.refresh_token ?? '',
      resource,
    });
    expect(refreshed.refresh_token).not.toBe(tokens.refresh_token);
    expect(await audienceOf(refreshed.access_token)).toBe(resource);

    const client = new Client({ name: 'credalent-e2e', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(mcpUrl, {
        requestInit: { headers: { Authorization: `Bearer ${refreshed.access_token}` } },
      }),
    );
    try {
      expect((await call(client, 'whoami')).structuredContent).toEqual({
        name: 'Ayesha Perera',
        role: 'Workspace admin',
        workspace,
      });
      expect((await call(client, 'list_jobs')).structuredContent).toMatchObject({ jobs: [] });
    } finally {
      await client.close();
    }

    // Last: the old refresh token is refused, and presenting it twice revokes the grant, so later steps go above this.
    await expect(
      refreshAuthorization(authorizationServerUrl, {
        metadata,
        clientInformation,
        refreshToken: tokens.refresh_token ?? '',
        resource,
      }),
    ).rejects.toBeInstanceOf(InvalidGrantError);
  });
});
