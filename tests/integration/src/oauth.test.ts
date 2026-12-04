import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Db } from '@credalent/db';
import { HOST_REDIRECTS, OAuthError, type AuthorizeRequest, type OAuthContract } from '@credalent/identity';
import { createIdentity, createOAuth } from '@credalent/identity/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-224: the authorization code grant against real PostgreSQL, as the non-owner aivera_app role: codes and tokens
// stored as hashes only, a code used once, and a reused code revoking the token issued from it.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const RESOURCE = 'https://app.credalent.example/api/mcp';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CLIENT = 'https://claude.ai/oauth/client-metadata.json';
const VERIFIER = 'v'.repeat(43);

let container: StartedPostgreSqlContainer;
let admin: Db;
let oauth: OAuthContract;
let clock = new Date('2026-12-04T09:00:00Z');
let userId: string;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

const request: AuthorizeRequest = {
  response_type: 'code',
  client_id: CLIENT,
  redirect_uri: REDIRECT,
  code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
  code_challenge_method: 'S256',
  resource: RESOURCE,
  clientName: HOST_REDIRECTS[REDIRECT] ?? '',
};
const exchange = (code: string, change: { code_verifier?: string; redirect_uri?: string; resource?: string } = {}) =>
  oauth.exchangeCode({
    grant_type: 'authorization_code',
    code,
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
    ...change,
  });
const refusal = (promise: Promise<unknown>) =>
  promise.then(
    () => 'issued',
    (error: unknown) => (error instanceof OAuthError ? error.code : error),
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  const app = createDb(urlFor('aivera_app'), { max: 2 });
  oauth = createOAuth(app, { now: () => clock });
  const user = await createIdentity(app, { trustedIssuer: 'https://tenant.credalent.example' }).upsertUserFromIdToken({
    issuer: 'https://tenant.credalent.example',
    subject: 'ayesha',
    email: 'ap@example.com',
    emailVerified: true,
    displayName: 'Ayesha Perera',
  });
  userId = user.id;
});

afterAll(async () => {
  await admin?.$client.end();
  await container?.stop();
});

describe('the authorization code grant on PostgreSQL', () => {
  it('exchanges a code for a 10-minute token whose audience is the resource; only hashes are stored', async () => {
    const code = await oauth.issueCode(userId, request);
    const { accessToken, expiresIn } = await exchange(code);
    expect(expiresIn).toBe(600);
    expect(await oauth.findAccessToken(accessToken, RESOURCE)).toEqual({ userId, clientId: CLIENT });
    // SAFETY: mutation check: dropped `grant.resource !== resource` in findAccessToken -> this test failed
    expect(await oauth.findAccessToken(accessToken, 'https://app.credalent.example/api/other')).toBeNull();
    // SAFETY: mutation check: newSecret in createOAuth prefixed an email -> this test failed (no email or id in the token)
    expect(accessToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(accessToken).not.toContain(userId);
    const stored = JSON.stringify(await admin.execute(sql`select * from identity.oauth_grant`));
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(accessToken);
    expect(stored).not.toContain('ap@example.com');
    clock = new Date(clock.getTime() + 600_000);
    expect(await oauth.findAccessToken(accessToken, RESOURCE)).toBeNull();
  });

  // SAFETY: mutation check: removed the codeUsedAt branch in exchangeCode -> this test failed (a second token issued)
  // SAFETY: mutation check: returned null without store.revoke on reuse -> this test failed (the first token still worked)
  it('Scenario: A code is used once: presenting it again is invalid_grant and revokes the token issued from it', async () => {
    const code = await oauth.issueCode(userId, request);
    const { accessToken } = await exchange(code);
    expect(await refusal(exchange(code))).toBe('invalid_grant');
    expect(await oauth.findAccessToken(accessToken, RESOURCE)).toBeNull();
  });

  // SAFETY: mutation check: dropped the verifier comparison in exchangeCode -> this test failed (a token issued)
  it('refuses a wrong PKCE verifier, and the code is used up by that attempt', async () => {
    const code = await oauth.issueCode(userId, request);
    expect(await refusal(exchange(code, { code_verifier: 'w'.repeat(43) }))).toBe('invalid_grant');
    expect(await refusal(exchange(code))).toBe('invalid_grant');
  });

  it('refuses a token request for another resource as invalid_target (RFC 8707)', async () => {
    const code = await oauth.issueCode(userId, request);
    expect(await refusal(exchange(code, { resource: 'https://app.credalent.example/api/other' }))).toBe(
      'invalid_target',
    );
  });

  it('refuses another redirect, an expired code and an unknown code', async () => {
    const wrongRedirect = await oauth.issueCode(userId, request);
    expect(
      await refusal(exchange(wrongRedirect, { redirect_uri: 'https://chatgpt.com/connector_platform_oauth_redirect' })),
    ).toBe('invalid_grant');
    const late = await oauth.issueCode(userId, request);
    clock = new Date(clock.getTime() + 121_000);
    expect(await refusal(exchange(late))).toBe('invalid_grant');
    expect(await refusal(exchange('no-such-code'))).toBe('invalid_grant');
  });
});
