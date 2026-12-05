import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import { HOST_REDIRECTS, OAuthError, type AuthorizeRequest, type OAuthContract } from '@credalent/identity';
import { createIdentity, createOAuth } from '@credalent/identity/composition';
import type { WorkspaceContext } from '@credalent/workspaces';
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
const exchange = (
  code: string,
  change: { code_verifier?: string; redirect_uri?: string; resource?: string; client_id?: string } = {},
) =>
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
/** A connection through another host's callback (AIV-P1-228: Claude by default, or ChatGPT). */
const connectWith = async (forUser: string, redirect = REDIRECT) =>
  exchange(await oauth.issueCode(forUser, { ...request, redirect_uri: redirect }), { redirect_uri: redirect });
const signedIn = (subject: string) =>
  createIdentity(app, { trustedIssuer: 'https://tenant.credalent.example' }).upsertUserFromIdToken({
    issuer: 'https://tenant.credalent.example',
    subject,
    email: `${subject}@example.com`,
    emailVerified: true,
    displayName: subject,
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
    expect(await oauth.findAccessToken(accessToken, RESOURCE)).toMatchObject({
      userId,
      clientId: CLIENT,
      workspaceChosen: false,
    });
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
    expect(await oauth.findAccessToken(second.accessToken, RESOURCE)).toMatchObject({
      userId,
      clientId: CLIENT,
      workspaceChosen: false,
    });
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

  it('refuses a refresh for another resource as invalid_target (RFC 8707)', async () => {
    const { refreshToken } = await connect();
    const other = { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: CLIENT } as const;
    expect(await refusal(oauth.refresh({ ...other, resource: 'https://app.credalent.example/api/other' }))).toBe(
      'invalid_target',
    );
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
  let audit: ReturnType<typeof createAudit>;
  let workspaces: ReturnType<typeof createWorkspaces>;
  let workspaceId: string;
  // The members page's removal (memberActions.ts removeMember), in one workspace transaction as the admin.
  const remove = (memberId: string) =>
    workspaces.withWorkspace({ userId }, workspaceId, async (ctx) => {
      for (const grantId of await oauth.revokeGrantsOf(memberId, ctx))
        await audit.record(
          { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: userId } },
          {
            action: 'connector.grant_revoked',
            subject: { type: 'member', id: memberId },
            note: 'membership_ended',
            after: { grantId },
          },
        );
      await workspaces.removeMember(ctx, memberId);
    });

  beforeAll(async () => {
    audit = createAudit(app);
    workspaces = createWorkspaces(app, audit);
    ({ id: workspaceId } = await workspaces.createWorkspace({
      name: 'Northwind Talent',
      company: 'Northwind Talent',
      hiringFocus: 'AI and LLM engineering',
      synthetic: true,
      creatorUserId: userId,
    }));
  });

  // SAFETY: mutation check: made revokeAllOf match no user (eq on clientId) -> this test failed (his token still worked)
  it('Scenario: Removing a member cuts their connections: every grant of his is revoked and audited, then he is removed', async () => {
    const rami = await signedIn('rami');
    await withWorkspace(app, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${rami.id}, 'recruiter', 'active')`,
      ),
    );
    const claude = await connect(rami.id);
    const chatgpt = await connect(rami.id);
    const ayesha = await connect(userId);

    await remove(rami.id);

    for (const grant of [claude, chatgpt]) {
      expect(await oauth.findAccessToken(grant.accessToken, RESOURCE)).toBeNull();
      expect(await refusal(refresh(grant.refreshToken))).toBe('invalid_grant');
    }
    expect(await oauth.findAccessToken(ayesha.accessToken, RESOURCE)).toMatchObject({
      userId,
      clientId: CLIENT,
      workspaceChosen: false,
    });
    const entries = await audit.listFor(workspaceId, { type: 'member', id: rami.id });
    expect(entries.map((e) => [e.action, e.note])).toEqual([
      ['connector.grant_revoked', 'membership_ended'],
      ['connector.grant_revoked', 'membership_ended'],
      ['member.removed', null],
    ]);
  });

  // SAFETY: mutation check: ran revokeGrantsOf in a transaction of its own (committed before removeMember) -> this test failed (his token stopped)
  it("an admin cannot cut a non-member's connections: the refused removal rolls the revocation back", async () => {
    const outsider = await signedIn('hassan');
    const grant = await connect(outsider.id);
    await expect(remove(outsider.id)).rejects.toThrow();
    expect(await oauth.findAccessToken(grant.accessToken, RESOURCE)).toMatchObject({
      userId: outsider.id,
      clientId: CLIENT,
    });
    expect(await audit.listFor(workspaceId, { type: 'member', id: outsider.id })).toEqual([]);
  });
});

describe("a member's connected apps on PostgreSQL (AIV-P1-228)", () => {
  const CHATGPT = 'https://chatgpt.com/connector_platform_oauth_redirect';
  let audit: ReturnType<typeof createAudit>;
  let workspaces: ReturnType<typeof createWorkspaces>;
  let workspaceId: string;
  let ayesha: string;
  let zaid: string;
  const asMember = <T>(member: string, work: (ctx: WorkspaceContext) => Promise<T>) =>
    workspaces.withWorkspace({ userId: member }, workspaceId, work);
  // The "Disconnect" server action's transaction (apps/web/src/features/connected-apps/services/disconnect.ts).
  const disconnect = (member: string, grantId: string) =>
    workspaces.withWorkspace({ userId: member }, workspaceId, async (ctx) => {
      if (!(await oauth.revokeGrantOf(ctx.userId, grantId, ctx))) throw new Error('refused');
      await audit.record(
        { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
        {
          action: 'connector.grant_revoked',
          subject: { type: 'member', id: ctx.userId },
          note: 'user_revoked',
          after: { grantId },
        },
      );
    });

  beforeAll(async () => {
    audit = createAudit(app);
    workspaces = createWorkspaces(app, audit);
    ayesha = (await signedIn('ayesha-apps')).id;
    zaid = (await signedIn('zaid-apps')).id;
    ({ id: workspaceId } = await workspaces.createWorkspace({
      name: 'Meridian Talent',
      company: 'Meridian Talent',
      hiringFocus: 'AI and LLM engineering',
      synthetic: true,
      creatorUserId: ayesha,
    }));
    await withWorkspace(app, workspaceId, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${zaid}, 'recruiter', 'active')`,
      ),
    );
  });

  // SAFETY: mutation check: dropped `eq(oauthGrant.userId, userId)` from listLive -> this test failed (Zaid's grant listed)
  it('Scenario: The list shows each connection: only her own live grants, oldest first, connected and last used', async () => {
    const connectedClaude = clock;
    const claude = await connectWith(ayesha);
    clock = new Date(clock.getTime() + DAY);
    await connectWith(ayesha, CHATGPT);
    const revoked = await connectWith(ayesha);
    await oauth.revokeToken(revoked.accessToken);
    await oauth.issueCode(ayesha, request); // a code never exchanged is no connection
    await connectWith(zaid);
    clock = new Date(clock.getTime() + 60 * 60_000);
    await refresh(claude.refreshToken);

    const listed = await asMember(ayesha, (ctx) => oauth.listGrantsOf(ayesha, ctx));
    expect(listed.map((g) => [HOST_REDIRECTS[g.redirectUri], g.connectedAt, g.lastUsedAt])).toEqual([
      ['Claude', connectedClaude, clock],
      ['ChatGPT', new Date(connectedClaude.getTime() + DAY), new Date(connectedClaude.getTime() + DAY)],
    ]);
    expect(await asMember(zaid, (ctx) => oauth.listGrantsOf(zaid, ctx))).toHaveLength(1);
    // Rami Panel has never connected an assistant.
    const rami = (await signedIn('rami-apps')).id;
    expect(await asMember(ayesha, (ctx) => oauth.listGrantsOf(rami, ctx))).toEqual([]);
  });

  it('Scenario: Disconnect stops the assistant: its next call finds no one, its refresh is refused, and it is audited', async () => {
    const claude = await connectWith(ayesha);
    const [grant] = (await asMember(ayesha, (ctx) => oauth.listGrantsOf(ayesha, ctx))).slice(-1);
    await disconnect(ayesha, grant?.id ?? '');
    expect(await oauth.findAccessToken(claude.accessToken, RESOURCE)).toBeNull();
    expect(await refusal(refresh(claude.refreshToken))).toBe('invalid_grant');
    expect((await asMember(ayesha, (ctx) => oauth.listGrantsOf(ayesha, ctx))).map((g) => g.id)).not.toContain(
      grant?.id,
    );
    const entries = await audit.listFor(workspaceId, { type: 'member', id: ayesha });
    expect(entries.map((e) => [e.action, e.note, e.actor])).toEqual([
      ['connector.grant_revoked', 'user_revoked', { type: 'user', id: ayesha }],
    ]);
    // A second "Disconnect" of the same grant is refused: it is no longer live.
    await expect(disconnect(ayesha, grant?.id ?? '')).rejects.toThrow('refused');
  });

  // SAFETY: mutation check: dropped `eq(oauthGrant.userId, userId)` from revokeOwn -> this test failed (her token stopped)
  it("Scenario: Nobody revokes another person's grant: Zaid's disconnect of Ayesha's grant id is refused, and it still works", async () => {
    const claude = await connectWith(ayesha);
    const [grant] = (await asMember(ayesha, (ctx) => oauth.listGrantsOf(ayesha, ctx))).slice(-1);
    await expect(disconnect(zaid, grant?.id ?? '')).rejects.toThrow('refused');
    expect(await oauth.findAccessToken(claude.accessToken, RESOURCE)).toMatchObject({
      grantId: grant?.id,
      userId: ayesha,
      clientId: CLIENT,
    });
    expect(await refusal(refresh(claude.refreshToken))).toBe('issued');
    expect(await audit.listFor(workspaceId, { type: 'member', id: zaid })).toEqual([]);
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

  // SAFETY: mutation check: dropped touchClient from refresh -> this test failed (the client was deleted on day 31)
  it('keeps a registered client while its grant refreshes, so the host can authorize again when the grant ends', async () => {
    const clientId = await oauth.registerClient([REDIRECT]);
    const code = await oauth.issueCode(userId, { ...request, client_id: clientId });
    let { refreshToken } = await exchange(code, { client_id: clientId });
    for (let day = 1; day < 30; day += 1) {
      clock = new Date(clock.getTime() + DAY);
      ({ refreshToken } = await refresh(refreshToken, clientId));
    }
    clock = new Date(clock.getTime() + 2 * DAY);
    await oauth.registerClient([REDIRECT]);
    expect(await oauth.findClient(clientId)).toEqual({ client_id: clientId, redirect_uris: [REDIRECT] });
  });
});

// AIV-P1-254: a loopback grant binds the exact redirect_uri the authorize request named, port included.
describe('Claude Code loopback callbacks on PostgreSQL (AIV-P1-254)', () => {
  const LOOPBACK = 'http://localhost:53682/callback';

  it('stores a registered loopback client exactly as sent, and exchanges its code on that exact redirect_uri', async () => {
    const clientId = await oauth.registerClient([LOOPBACK]);
    expect(await oauth.findClient(clientId)).toEqual({ client_id: clientId, redirect_uris: [LOOPBACK] });
    const code = await oauth.issueCode(userId, {
      ...request,
      client_id: clientId,
      redirect_uri: LOOPBACK,
      clientName: null,
    });
    expect((await exchange(code, { client_id: clientId, redirect_uri: LOOPBACK })).expiresIn).toBe(600);
    expect(await refusal(exchange(code, { client_id: clientId, redirect_uri: LOOPBACK }))).toBe('invalid_grant');
  });

  // SAFETY: mutation check: removed `grant.redirectUri === request.redirect_uri` from exchangeCode -> this test failed
  it.each(['http://localhost:53683/callback', 'http://127.0.0.1:53682/callback', 'http://localhost/callback'])(
    'Scenario Outline: The token exchange binds the exact redirect_uri: %s is invalid_grant and uses the code up',
    async (presented) => {
      const code = await oauth.issueCode(userId, { ...request, redirect_uri: LOOPBACK, clientName: null });
      expect(await refusal(exchange(code, { redirect_uri: presented }))).toBe('invalid_grant');
      expect(await refusal(exchange(code, { redirect_uri: LOOPBACK }))).toBe('invalid_grant');
    },
  );
});
