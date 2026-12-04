import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createAudit } from '@credalent/audit/composition';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import type { OAuthContract } from '@credalent/identity';
import { createIdentity, createOAuth } from '@credalent/identity/composition';
import type { JobsContract } from '@credalent/jobs';
import { createJobs } from '@credalent/jobs/composition';
import { ForbiddenError, type WorkspaceContext, type WorkspacesContract } from '@credalent/workspaces';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-226: a copy of the chain the MCP guard (apps/web/src/server/mcp.ts) runs for every tool call, against real PostgreSQL as
// the non-owner aivera_app role: the bearer token names the user, the user's active workspace is read server-side, the
// call runs in that workspace's scoped transaction and is authorised there. Synthetic cast only (personas.md).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');
const RESOURCE = 'https://app.credalent.example/api/mcp';
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';
const CLIENT = 'https://claude.ai/oauth/client-metadata.json';
const VERIFIER = 'v'.repeat(43);
const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1'; // admin of Demo
const NOW = new Date('2026-12-04T09:00:00Z');

let container: StartedPostgreSqlContainer;
let admin: Db;
let oauth: OAuthContract;
let audit: AuditContract;
let workspaces: WorkspacesContract;
let jobs: JobsContract;
const tokens: Record<'ayesha' | 'hana', string> = { ayesha: '', hana: '' };
let meridian: string;
let ayeshaId: string;
let demo: string;
let seniorAiEngineer: string;
let app: Db;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

/** What the guard does with a bearer token before any tool runs: the user, then their active workspace's context. */
async function asCaller<T>(token: string, work: (ctx: WorkspaceContext) => Promise<T>): Promise<T> {
  const grant = await oauth.findAccessToken(token, RESOURCE);
  if (!grant) throw new Error('401');
  const workspaceId = await workspaces.activeWorkspace(grant.userId);
  if (!workspaceId) throw new ForbiddenError();
  return workspaces.withWorkspace({ userId: grant.userId }, workspaceId, work);
}

const tokenFor = async (userId: string) => {
  const code = await oauth.issueCode(userId, {
    response_type: 'code',
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    code_challenge_method: 'S256',
    resource: RESOURCE,
    clientName: 'Claude',
  });
  const { accessToken } = await oauth.exchangeCode({
    grant_type: 'authorization_code',
    code,
    client_id: CLIENT,
    redirect_uri: REDIRECT,
    code_verifier: VERIFIER,
  });
  return accessToken;
};

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });
  app = createDb(urlFor('aivera_app'), { max: 2 });
  audit = createAudit(app, () => NOW);
  oauth = createOAuth(app, { now: () => NOW });
  workspaces = createWorkspaces(app, audit);
  jobs = createJobs(workspaces, audit, () => NOW);
  const identity = createIdentity(app, { trustedIssuer: 'https://tenant.credalent.example' });
  const user = (subject: string, email: string, displayName: string) =>
    identity.upsertUserFromIdToken({
      issuer: 'https://tenant.credalent.example',
      subject,
      email,
      emailVerified: true,
      displayName,
    });
  const ayesha = await user('ayesha', 'ap@example.com', 'Ayesha Perera');
  ayeshaId = ayesha.id;
  const hana = await user('hana', 'hana.owner@example.com', 'Hana Owner');
  const workspace = async (name: string, creatorUserId: string) =>
    (await workspaces.createWorkspace({ name, company: name, hiringFocus: 'AI', synthetic: true, creatorUserId })).id;
  meridian = await workspace('Meridian Talent', ayesha.id);
  demo = await workspace('Demo', ALEX);
  const job = (workspaceId: string, userId: string, title: string) =>
    workspaces.withWorkspace({ userId }, workspaceId, (ctx) =>
      jobs.createJob(ctx, {
        title,
        jobType: 'software_engineering',
        description: `${title}, synthetic.`,
        synthetic: true,
      }),
    );
  await job(meridian, ayesha.id, 'Data Engineer');
  seniorAiEngineer = (await job(demo, ALEX, 'Senior AI Engineer')).id;
  await withWorkspace(app, demo, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${hana.id}, 'hiring_owner', 'active')`,
    ),
  );
  tokens.ayesha = await tokenFor(ayesha.id);
  tokens.hana = await tokenFor(hana.id);
});

afterAll(async () => {
  await admin?.$client.end();
  await container?.stop();
});

describe("the MCP guard's chain on PostgreSQL", () => {
  it("a token's user runs in their own active workspace, as their own role", async () => {
    expect(await asCaller(tokens.ayesha, async (ctx) => [ctx.workspaceId, ctx.role])).toEqual([meridian, 'admin']);
    expect(await asCaller(tokens.hana, async (ctx) => [ctx.workspaceId, ctx.role])).toEqual([demo, 'hiring_owner']);
  });

  // SAFETY: mutation check: dropped `grant.revokedAt` from findAccessToken's refusal -> this test failed (the call ran)
  it('Scenario: Revocation stops the token: the next MCP call is refused as 401 (AIV-P1-225)', async () => {
    const token = await tokenFor(ayeshaId);
    expect(await asCaller(token, async () => 'ran')).toBe('ran');
    await oauth.revokeToken(token);
    await expect(asCaller(token, async () => 'ran')).rejects.toThrow('401');
  });

  it('Scenario: A token for another audience is refused', async () => {
    expect(await oauth.findAccessToken(tokens.ayesha, 'https://app.credalent.example/api/other')).toBeNull();
  });

  // SAFETY: mutation check: disabled row-level security on jobs.job first -> this test failed (Senior AI Engineer read)
  it('Scenario: Workspace isolation holds with the repository filter removed', async () => {
    const titles = await asCaller(tokens.ayesha, async ({ tx }) =>
      [...(await tx.execute<{ title: string }>(sql`select title from jobs.job`))].map((r) => r.title),
    );
    expect(titles).toEqual(['Data Engineer']);
  });

  it('Scenario: Role and job scoping are the same as in the app', async () => {
    await expect(
      asCaller(tokens.hana, (ctx) => workspaces.authorize(ctx, 'job.view', { jobId: seniorAiEngineer })),
    ).rejects.toThrow(ForbiddenError);
    // whoami's own action is open to every member, a hiring owner with no job included.
    await expect(asCaller(tokens.hana, (ctx) => workspaces.authorize(ctx, 'member.self'))).resolves.toBeUndefined();
  });

  // AIV-P1-227: the setting the guard reads (mcpTool, proven with its mutation check in apps/web/src/server/mcp.test.ts),
  // changed by the admin and read in the token's user's own workspace on PostgreSQL.
  it("the connector switch is read in the caller's own workspace: off by default, on, then off", async () => {
    const on = (token: string) => asCaller(token, async (ctx) => (await workspaces.getSettings(ctx)).connectorEnabled);
    expect(await on(tokens.ayesha)).toBe(false);
    await asCaller(tokens.ayesha, (ctx) =>
      workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked for it' }),
    );
    expect(await on(tokens.ayesha)).toBe(true);
    // Hana's Demo workspace was never turned on: Meridian's switch is Meridian's alone.
    expect(await on(tokens.hana)).toBe(false);
    await asCaller(tokens.ayesha, (ctx) => workspaces.setConnector(ctx, { enabled: false, reason: 'Pilot paused' }));
    expect(await on(tokens.ayesha)).toBe(false);
  });
});

// AIV-P1-245: what the first run stands on, on PostgreSQL: the grant remembers that its user said which workspace, the
// switch moves the one pointer the browser reads too (ADR-009), and is audited via the connector. The guard's decision
// and its mutation checks are in apps/web (features/mcp/domain/firstRun.test.ts, server/mcp.test.ts).
const chosen = async (token: string) => (await oauth.findAccessToken(token, RESOURCE))?.workspaceChosen;

describe('Feature: The first call in ChatGPT or Claude lands the recruiter in the right workspace', () => {
  it('Scenario: Several workspaces are asked about once per grant: chosen on that grant only, a reconnect asks again', async () => {
    // Ayesha, admin of Meridian Talent, is also a recruiter in Demo.
    await withWorkspace(app, demo, (tx) =>
      tx.execute(
        sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${demo}, ${ayeshaId}, 'recruiter', 'active')`,
      ),
    );
    expect((await workspaces.listMyWorkspaces(ayeshaId)).map((w) => [w.name, w.status])).toEqual([
      ['Meridian Talent', 'active'],
      ['Demo', 'active'],
    ]);
    const claude = await tokenFor(ayeshaId);
    const other = await tokenFor(ayeshaId);
    expect(await chosen(claude)).toBe(false);

    // switch_workspace: the module's switch, then the token's own grant marked.
    await workspaces.switchWorkspace({ userId: ayeshaId }, demo, 'connector');
    const grant = await oauth.findAccessToken(claude, RESOURCE);
    await oauth.markWorkspaceChosen(grant?.grantId ?? '');
    expect(await chosen(claude)).toBe(true);
    // Another grant of hers (another connection) and a reconnect still ask.
    expect(await chosen(other)).toBe(false);
    expect(await chosen(await tokenFor(ayeshaId))).toBe(false);
  });

  it('the switch moves workspaces.active_workspace, the pointer her browser session opens, and is audited via the connector', async () => {
    // What the app's request context reads on her next page load (`inActiveWorkspace`).
    expect(await workspaces.activeWorkspace(ayeshaId)).toBe(demo);
    expect(await asCaller(tokens.ayesha, async (ctx) => ctx.workspaceId)).toBe(demo);
    const entries = await audit.listFor(demo, { type: 'workspace', id: demo });
    expect(entries.filter((e) => e.action === 'workspace.switched')).toEqual([
      expect.objectContaining({ actor: { type: 'user', id: ayeshaId }, after: { via: 'connector' }, note: null }),
    ]);
    // Back to Meridian Talent from the app's switcher, then keeping it from the chat: the active workspace is unchanged.
    await workspaces.switchWorkspace({ userId: ayeshaId }, meridian);
    await workspaces.switchWorkspace({ userId: ayeshaId }, meridian, 'connector');
    expect(await workspaces.activeWorkspace(ayeshaId)).toBe(meridian);
    const back = await audit.listFor(meridian, { type: 'workspace', id: meridian });
    expect(back.filter((e) => e.action === 'workspace.switched').map((e) => e.after)).toEqual([
      { via: 'app' },
      { via: 'connector' },
    ]);
  });

  it('a switch to a workspace she is not in is refused, unaudited, and her active workspace is kept', async () => {
    const elsewhere = (
      await workspaces.createWorkspace({
        name: 'Gulf Talent Partners',
        company: 'Gulf Talent Partners',
        hiringFocus: 'AI',
        synthetic: true,
        creatorUserId: ALEX,
      })
    ).id;
    await expect(workspaces.switchWorkspace({ userId: ayeshaId }, elsewhere, 'connector')).rejects.toThrow(
      ForbiddenError,
    );
    expect(await workspaces.activeWorkspace(ayeshaId)).toBe(meridian);
    const entries = await audit.listFor(elsewhere, { type: 'workspace', id: elsewhere });
    expect(entries.some((e) => e.action === 'workspace.switched')).toBe(false);
  });
});
