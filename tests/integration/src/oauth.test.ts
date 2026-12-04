import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createDb, type Db } from '@credalent/db';
import { HOST_REDIRECTS, OAuthError, type AuthorizeRequest, type OAuthContract } from '@credalent/identity';
import { createIdentity, createOAuth } from '@credalent/identity/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-224 and AIV-P1-225: the authorization server against real PostgreSQL, as the non-owner aivera_app role: codes
// and tokens stored as hashes only, a code used once, refresh tokens rotated with replay detection and a 30-day limit,
// revocation, a member's grants revoked in the workspace's transaction, and registered clients deleted after 30 days.

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const RESOURCE = 'https://app.credalent.example/api/mcp';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CLIENT = 'https://claude.ai/oauth/client-metadata.json';
const VERIFIER = 'v'.repeat(43);

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let oauth: OAuthContract;
let clock = new Date('2026-12-04T09:00:00Z');
let userId: string;
const DAY = 24 * 60 * 60_000;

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
const refresh = (refreshToken: string, clientId = CLIENT) =>
  oauth.refresh({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId });
const connect = async (forUser = userId) => exchange(await oauth.issueCode(forUser, request));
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
  app = createDb(urlFor('aivera_app'), { max: 2 });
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

describe('refresh tokens on PostgreSQL (AIV-P1-225)', () => {
  it('Scenario: A refresh token rotates: new tokens for 10 minutes, and the old access token stops; only hashes stored', async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken);
    expect(second.expiresIn).toBe(600);
    expect(second.refreshToken).not.toBe(first.refreshToken);
    expect(await oauth.findAccessToken(second.accessToken, RESOURCE)).toEqual({ userId, clientId: CLIENT });
    expect(await oauth.findAccessToken(first.accessToken, RESOURCE)).toBeNull();
    const stored = JSON.stringify(await admin.execute(sql`select * from identity.oauth_refresh_token`));
    for (const token of [first.refreshToken, second.refreshToken]) expect(stored).not.toContain(token);
    expect(await refusal(refresh(first.refreshToken))).toBe('invalid_grant');
  });

  // SAFETY: mutation check: dropped store.revoke from the usedAt branch in refresh -> this test failed (R2 still refreshed)
  it('Scenario: A replayed refresh token cuts the whole grant: R2 and every access token stop working', async () => {
    const first = await connect();
    const second = await refresh(first.refreshToken);
    expect(await refusal(refresh(first.refreshToken))).toBe('invalid_grant');
    expect(await refusal(refresh(second.refreshToken))).toBe('invalid_grant');
    expect(await oauth.findAccessToken(second.accessToken, RESOURCE)).toBeNull();
  });

  it('refuses a refresh token presented by another client, without using it up', async () => {
    const { refreshToken } = await connect();
    expect(await refusal(refresh(refreshToken, 'https://chatgpt.com/oauth/client.json'))).toBe('invalid_grant');
    expect(await refusal(refresh(refreshToken))).toBe('issued');
  });

  // SAFETY: mutation check: dropped the endsAt comparison in refresh -> this test failed (the day-30 refresh was issued)
  it('Scenario: The 30-day limit holds: a grant refreshed daily is refused 30 days after it was made', async () => {
    let { refreshToken } = await connect();
    for (let day = 1; day < 30; day += 1) {
      clock = new Date(clock.getTime() + DAY);
      ({ refreshToken } = await refresh(refreshToken));
    }
    clock = new Date(clock.getTime() + DAY);
    expect(await refusal(refresh(refreshToken))).toBe('invalid_grant');
  });

  it('Scenario: Revocation stops the token: the next refresh is refused and the access token finds no one', async () => {
    const byRefresh = await connect();
    await oauth.revokeToken(byRefresh.refreshToken);
    expect(await refusal(refresh(byRefresh.refreshToken))).toBe('invalid_grant');
    expect(await oauth.findAccessToken(byRefresh.accessToken, RESOURCE)).toBeNull();
    const byAccess = await connect();
    await oauth.revokeToken(byAccess.accessToken);
    expect(await refusal(refresh(byAccess.refreshToken))).toBe('invalid_grant');
    await expect(oauth.revokeToken('no-such-token')).resolves.toBeUndefined();
  });

  it('deletes ended grants and their refresh tokens when the next code is issued', async () => {
    const { refreshToken } = await connect();
    clock = new Date(clock.getTime() + 31 * DAY);
    await oauth.issueCode(userId, request);
    const left = await admin.execute(
      sql`select ends_at from identity.oauth_grant where ends_at <= ${clock.toISOString()}`,
    );
    expect(left).toHaveLength(0);
    expect(await refusal(refresh(refreshToken))).toBe('invalid_grant');
  });
});

describe("a member's grants on PostgreSQL (AIV-P1-225)", () => {
  // SAFETY: mutation check: made revokeAllOf match no user (eq on clientId) -> this test failed (his token still worked)
  it('Scenario: Removing a member cuts their connections: every live grant of his is revoked in the workspace transaction and audited', async () => {
    const identity = createIdentity(app, { trustedIssuer: 'https://tenant.credalent.example' });
    const rami = await identity.upsertUserFromIdToken({
      issuer: 'https://tenant.credalent.example',
      subject: 'rami',
      email: 'rami@example.com',
      emailVerified: true,
      displayName: 'Rami Panel',
    });
    const audit = createAudit(app);
    const workspaces = createWorkspaces(app, audit);
    const workspace = await workspaces.createWorkspace({
      name: 'Northwind Talent',
      company: 'Northwind Talent',
      hiringFocus: 'AI and LLM engineering',
      synthetic: true,
      creatorUserId: userId,
    });
    const claude = await connect(rami.id);
    const chatgpt = await connect(rami.id);
    const ayesha = await connect(userId);

    const revoked = await workspaces.withWorkspace({ userId }, workspace.id, async (ctx) => {
      const ids = await oauth.revokeGrantsOf(rami.id, ctx);
      for (const grantId of ids)
        await audit.record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: userId } },
          {
            action: 'connector.grant_revoked',
            subject: { type: 'member', id: rami.id },
            note: 'membership_ended',
            after: { grantId },
          },
        );
      return ids;
    });

    expect(revoked).toHaveLength(2);
    for (const grant of [claude, chatgpt]) {
      expect(await oauth.findAccessToken(grant.accessToken, RESOURCE)).toBeNull();
      expect(await refusal(refresh(grant.refreshToken))).toBe('invalid_grant');
    }
    expect(await oauth.findAccessToken(ayesha.accessToken, RESOURCE)).toEqual({ userId, clientId: CLIENT });
    const entries = await audit.listFor(workspace.id, { type: 'member', id: rami.id });
    expect(entries.map((e) => [e.action, e.note])).toEqual([
      ['connector.grant_revoked', 'membership_ended'],
      ['connector.grant_revoked', 'membership_ended'],
    ]);
  });
});

describe('dynamic client registration on PostgreSQL (AIV-P1-225)', () => {
  it('stores a registered client with its redirects, and deletes it after 30 days unused', async () => {
    const used = await oauth.registerClient([REDIRECT]);
    const unused = await oauth.registerClient([REDIRECT]);
    expect(used).toMatch(/^[A-Za-z0-9_-]{43}$/);
    clock = new Date(clock.getTime() + 20 * DAY);
    expect(await oauth.findClient(used)).toEqual({ client_id: used, redirect_uris: [REDIRECT] });
    clock = new Date(clock.getTime() + 11 * DAY);
    await oauth.registerClient([REDIRECT]);
    expect(await oauth.findClient(unused)).toBeNull();
    expect(await oauth.findClient(used)).toEqual({ client_id: used, redirect_uris: [REDIRECT] });
  });
});
