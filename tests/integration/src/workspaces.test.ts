import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { AuditContract } from '@credalent/audit';
import { createDb, withWorkspace, type Db } from '@credalent/db';
import {
  DEFAULT_SETTINGS,
  ForbiddenError,
  SettingsError,
  WorkspaceError,
  WorkspacePausedError,
  type Client,
  type MemberStatus,
  type Role,
  type WorkspaceContext,
  type WorkspacesContract,
} from '@credalent/workspaces';
import { createAudit } from '@credalent/audit/composition';
import { createIdentity } from '@credalent/identity/composition';
import { createNotifications } from '@credalent/notifications/composition';
import { createWorkspaces } from '@credalent/workspaces/composition';
import { resolveActiveWorkspace } from '../../../modules/workspaces/src/infrastructure/repository.ts';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// AIV-P0-008 and AIV-P0-010 acceptance scenarios against real PostgreSQL, connected as the non-owner aivera_app role
// (ADR-004, ADR-005).

const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const dbCli = join(import.meta.dirname, '..', '..', '..', 'packages', 'db', 'src', 'cli.ts');

// Synthetic user ids (opaque ids from the identity module).
const ALEX = '0190d4a2-0000-7000-8000-00000000a1e1';
const user = (n: number) => `0190d4a2-0000-7000-8000-${String(n).padStart(12, '0')}`;

let container: StartedPostgreSqlContainer;
let admin: Db;
let app: Db;
let workspaces: WorkspacesContract;
let audit: AuditContract;

const urlFor = (role: string) =>
  `postgres://${role}:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;

/** `pnpm db:migrate`: the same CLI the root script runs, against the test container. */
const dbMigrate = () =>
  execFileSync(process.execPath, [dbCli, 'migrate'], {
    env: { ...process.env, DATABASE_MIGRATOR_URL: urlFor('aivera_migrator') },
  });

const newWorkspace = (name: string, creatorUserId = ALEX) =>
  workspaces.createWorkspace({
    name,
    company: name,
    hiringFocus: 'AI and LLM engineering',
    synthetic: true,
    creatorUserId,
  });

/** Adds a member directly, as aivera_app inside the workspace (inviting is AIV-P1-003). */
const addMember = (workspaceId: string, userId: string, role: Role, status: MemberStatus = 'active') =>
  withWorkspace(app, workspaceId, (tx) =>
    tx.execute(
      sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${workspaceId}, ${userId}, ${role}, ${status})`,
    ),
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  dbMigrate();
  app = createDb(urlFor('aivera_app'), { max: 1 }); // one connection, so the reused-connection case below is real
  audit = createAudit(app);
  workspaces = createWorkspaces(app, audit);
});

afterAll(async () => {
  await app?.$client.end();
  await admin?.$client.end();
  await container?.stop();
});

const applied = async () =>
  Number((await admin.execute<{ n: string }>(sql`select count(*) as n from migrations.workspaces`))[0]?.n);

describe('Scenario: Migrations are forward-only and per schema', () => {
  it('the workspaces schema has its own migrations table and a second pnpm db:migrate applies nothing', async () => {
    expect(await applied()).toBe(23);
    dbMigrate();
    expect(await applied()).toBe(23);
  });

  it('the tables are owned by aivera_migrator; the workspace-owned ones have row-level security enabled and forced', async () => {
    const tables = await admin.execute<{ name: string; owner: string; rls: boolean; forced: boolean }>(sql`
      select t.tablename as name, t.tableowner as owner, c.relrowsecurity as rls, c.relforcerowsecurity as forced
      from pg_tables t join pg_class c on c.oid = format('%I.%I', t.schemaname, t.tablename)::regclass
      where t.schemaname = 'workspaces' order by name`);
    expect([...tables]).toEqual([
      // Keyed on the user, not workspace-owned (AIV-P0-010): read before any workspace is open.
      { name: 'active_workspace', owner: 'aivera_migrator', rls: false, forced: false },
      { name: 'ai_token_usage', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'branding', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'client', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'connector_confirmations', owner: 'aivera_migrator', rls: true, forced: true },
      // The operator console's list (AIV-P2-036, ADR-012): workspace id and created date only, no tenant data.
      { name: 'directory', owner: 'aivera_migrator', rls: false, forced: false },
      { name: 'invitation', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'job_grant', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'member', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'settings', owner: 'aivera_migrator', rls: true, forced: true },
      { name: 'workspace', owner: 'aivera_migrator', rls: true, forced: true },
    ]);
  });
});

describe('Scenario: Creating a workspace makes the creator its admin', () => {
  it('"Alex Recruiter" creates "Demo Hiring Co" and is a member with role admin', async () => {
    const created = await newWorkspace('Demo Hiring Co');
    expect(created).toMatchObject({ name: 'Demo Hiring Co', hiringFocus: 'AI and LLM engineering', synthetic: true });

    const rows = await withWorkspace(app, created.id, (tx) =>
      tx.execute<{ name: string }>(sql`select name from workspaces.workspace`),
    );
    expect([...rows]).toEqual([{ name: 'Demo Hiring Co' }]);
    expect(await workspaces.getMembership(ALEX, created.id)).toEqual({
      userId: ALEX,
      workspaceId: created.id,
      role: 'admin',
      status: 'active',
      title: null,
    });
    expect(await workspaces.activeWorkspace(ALEX)).toBe(created.id);
  });

  // AIV-P1-001: "the audit log records 'workspace created' with my name and the time".
  // SAFETY: mutation check: removed store.audit from createWorkspace -> this test failed (no entry)
  it('records "workspace created" by the creator, with the time', async () => {
    const created = await newWorkspace('Audited Hiring Co');
    const entries = await audit.listFor(created.id, { type: 'workspace', id: created.id });
    expect(entries).toEqual([
      expect.objectContaining({ action: 'workspace.created', actor: { type: 'user', id: ALEX } }),
    ]);
    expect(entries[0]?.occurredAt).toBeInstanceOf(Date);
  });

  // SAFETY: mutation check: wrote the audit entry in a second inWorkspace transaction -> this test failed (workspace row left)
  it('a failing step leaves no workspace, member or active-workspace row', async () => {
    const failing = createWorkspaces(app, { ...audit, record: () => Promise.reject(new Error('audit down')) });
    const creator = user(99);
    await expect(
      failing.createWorkspace({ name: 'Rolled Back Co', company: '', hiringFocus: 'sales', creatorUserId: creator }),
    ).rejects.toThrow('audit down');
    const left = await admin.execute<{ n: string }>(sql`
      select (select count(*) from workspaces.workspace where name = 'Rolled Back Co')
        + (select count(*) from workspaces.member where user_id = ${creator})
        + (select count(*) from workspaces.active_workspace where user_id = ${creator}) as n`);
    expect(Number(left[0]?.n)).toBe(0);
  });
});

describe('Scenario: Members of another workspace are invisible at the database', () => {
  let w1: string;
  let w2: string;

  beforeAll(async () => {
    w1 = (await newWorkspace('W1')).id;
    w2 = (await newWorkspace('W2')).id;
    await addMember(w1, user(11), 'recruiter');
    await addMember(w1, user(12), 'interviewer');
    await addMember(w2, user(21), 'hiring_owner');
  });

  // SAFETY: mutation check: NO FORCE + DISABLE ROW LEVEL SECURITY on workspaces.member -> this test failed (saw 6 members of every workspace)
  // SAFETY: mutation check: replaced policy member_tenant_isolation with USING (true) -> this test failed (saw 6)
  // SAFETY: mutation check: dropped policy member_tenant_isolation -> this scenario failed (default deny refused the W1 inserts)
  it('a query with no WHERE clause in the W1 transaction returns exactly the 3 members of W1', async () => {
    const rows = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ user_id: string; workspace_id: string }>(sql`select user_id, workspace_id from workspaces.member`),
    );
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.workspace_id))).toEqual(new Set([w1]));
    expect(await workspaces.withWorkspace({ userId: ALEX }, w2, (ctx) => workspaces.listMembers(ctx))).toHaveLength(2);
  });

  // AIV-P2-061: what the members page, the add-job form, an email's sender and the rubric emails read, on this one-connection pool: a read
  // that took a second pooled connection while the context holds the only one would wait forever.
  // SAFETY: mutation check: getUser ignoring `within` (read through its own transaction) -> this test failed (timed out)
  // SAFETY: mutation check: listMembers through inWorkspace instead of ctx.tx -> this test failed (timed out)
  it('a request reads its workspace, members and their users on the one connection its context holds', async () => {
    const identity = createIdentity(app, { trustedIssuer: 'https://tenant.credalent.example' });
    const alex = await identity.upsertUserFromIdToken({
      issuer: 'https://tenant.credalent.example',
      subject: 'alex-one-connection',
      email: 'alex.rivera@example.com',
      emailVerified: true,
      displayName: 'Alex Rivera',
    });
    const { id } = await newWorkspace('One connection', alex.id);
    await addMember(id, user(31), 'recruiter');
    const read = workspaces.withWorkspace({ userId: alex.id }, id, async (ctx) => ({
      workspace: (await workspaces.getWorkspace(ctx))?.name,
      members: (await workspaces.listMembers(ctx)).length,
      users: await Promise.all(
        (await workspaces.listMembers(ctx)).map(async (m) => (await identity.getUser(m.userId, ctx))?.email ?? null),
      ),
    }));
    await expect(
      Promise.race([read, sleep(5_000).then(() => Promise.reject(new Error('a second connection was awaited')))]),
    ).resolves.toEqual({
      workspace: 'One connection',
      members: 2,
      // user(31) has no identity row: null, read on the same connection.
      users: expect.arrayContaining(['alex.rivera@example.com', null]),
    });
  });

  // SAFETY: mutation check: replaced the policy with one using current_setting('app.workspace_id', true)::uuid (no nullif) -> this test failed (invalid input syntax for type uuid: "")
  it('the same query with no app.workspace_id set returns no rows, on a connection that already ran a workspace transaction', async () => {
    expect([...(await app.execute(sql`select * from workspaces.member`))]).toEqual([]);
    expect([...(await app.execute(sql`select * from workspaces.workspace`))]).toEqual([]);
  });

  // SAFETY: mutation check: replaced policy workspace_tenant_isolation with USING (true) -> this test failed (saw 3 workspaces)
  it('only the scoped workspace itself is visible in workspaces.workspace', async () => {
    const rows = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ id: string }>(sql`select id from workspaces.workspace`),
    );
    expect([...rows]).toEqual([{ id: w1 }]);
  });

  // SAFETY: mutation check: ALTER POLICY member_tenant_isolation ... WITH CHECK (true) -> this test failed (the insert succeeded)
  it("a write of a member into another workspace is refused by the policy's WITH CHECK", async () => {
    await expect(
      withWorkspace(app, w1, (tx) =>
        tx.execute(
          sql`insert into workspaces.member (workspace_id, user_id, role, status) values (${w2}, ${user(99)}, 'admin', 'active')`,
        ),
      ),
    ).rejects.toThrow(expect.objectContaining({ code: '42501' }));
  });

  it('getMembership does not find a W2 member in W1', async () => {
    expect(await workspaces.getMembership(user(21), w1)).toBeNull();
  });
});

describe('getMembership returns active memberships only', () => {
  // SAFETY: mutation check: returned findMember's row without the status check -> this test failed (got the removed and invited rows)
  it('a removed or invited member gets null', async () => {
    const { id } = await newWorkspace('Statuses');
    await addMember(id, user(71), 'recruiter', 'removed');
    await addMember(id, user(72), 'admin', 'invited');
    expect(await workspaces.getMembership(user(71), id)).toBeNull();
    expect(await workspaces.getMembership(user(72), id)).toBeNull();
    expect(await workspaces.getMembership(ALEX, id)).not.toBeNull();
  });
});

describe('Scenario: The application role cannot switch RLS off', () => {
  // SAFETY: mutation check: ran ALTER TABLE workspaces.member OWNER TO aivera_app -> this test failed (the ALTER succeeded)
  it.each(['member', 'workspace', 'client', 'job_grant', 'ai_token_usage', 'settings', 'branding'])(
    'aivera_app running DISABLE ROW LEVEL SECURITY on %s gets a permission error',
    async (table) => {
      await expect(
        app.execute(
          sql`alter table ${sql.identifier('workspaces')}.${sql.identifier(table)} disable row level security`,
        ),
      ).rejects.toThrow(expect.objectContaining({ code: '42501' }));
    },
  );
});

describe('Scenario: The last admin cannot be removed', () => {
  // SAFETY: mutation check: removed the last-admin check in assertCanChangeRole -> this test failed (the change was applied)
  it('the only admin changing their own role to recruiter is refused and nothing changes', async () => {
    const { id } = await newWorkspace('One admin');
    await addMember(id, user(31), 'recruiter');
    await expect(
      workspaces.changeRole({ workspaceId: id, actorUserId: ALEX, targetUserId: ALEX, role: 'recruiter' }),
    ).rejects.toThrow(new WorkspaceError('last_admin'));
    await expect(
      workspaces.changeRole({ workspaceId: id, actorUserId: ALEX, targetUserId: ALEX, role: 'recruiter' }),
    ).rejects.toThrow('A workspace needs at least one admin');
    expect((await workspaces.getMembership(ALEX, id))?.role).toBe('admin');
  });
});

const lockWaits = async () =>
  Number(
    (
      await admin.execute<{ n: string }>(
        sql`select count(*) as n from pg_stat_activity where usename = 'aivera_app' and wait_event_type = 'Lock'`,
      )
    )[0]?.n,
  );

describe('The last-admin rule holds under concurrency', () => {
  let other: Db;
  afterAll(() => other?.$client.end());

  // SAFETY: mutation check: removed .for('update') from lockMembers -> this test failed (both demotions applied, no admin left)
  it('while one admin demotes themselves uncommitted, the other admin stepping down waits and is then refused', async () => {
    const { id } = await newWorkspace('Two admins');
    const sam = user(61);
    await addMember(id, sam, 'admin');
    other = createDb(urlFor('aivera_app'), { max: 1 });

    let change: Promise<void> | undefined;
    await withWorkspace(other, id, async (tx) => {
      // What a concurrent changeRole does: lock every member row, then demote Alex, not yet committed.
      await tx.execute(
        sql`select user_id from workspaces.member where workspace_id = ${id} order by user_id for update`,
      );
      await tx.execute(
        sql`update workspaces.member set role = 'recruiter' where workspace_id = ${id} and user_id = ${ALEX}`,
      );
      change = workspaces.changeRole({ workspaceId: id, actorUserId: sam, targetUserId: sam, role: 'recruiter' });
      change.catch(() => {}); // awaited below; avoids an unhandled rejection while this transaction is open
      for (let i = 0; (await lockWaits()) === 0; i++) {
        if (i > 200) throw new Error('changeRole never waited on the lock');
        await sleep(25);
      }
    });

    await expect(change).rejects.toThrow(new WorkspaceError('last_admin'));
    expect((await workspaces.getMembership(sam, id))?.role).toBe('admin');
  });
});

describe('Scenario Outline: Only admins change roles', () => {
  let id: string;
  const actors: Record<Role, string> = {
    admin: ALEX,
    recruiter: user(41),
    hiring_owner: user(42),
    interviewer: user(43),
  };

  beforeAll(async () => {
    id = (await newWorkspace('Roles')).id;
    for (const role of ['recruiter', 'hiring_owner', 'interviewer'] as const) await addMember(id, actors[role], role);
  });

  // Each row gets its own target so the admin row's change cannot affect the others.
  // SAFETY: mutation check: removed the actor-is-admin check in assertCanChangeRole -> the three 403 rows failed (the change was applied)
  it.each<[Role, 'changed' | '403', number]>([
    ['admin', 'changed', 51],
    ['recruiter', '403', 52],
    ['hiring_owner', '403', 53],
    ['interviewer', '403', 54],
  ])("a %s changing another member's role: %s", async (role, result, targetNumber) => {
    const target = user(targetNumber);
    await addMember(id, target, 'interviewer');
    const change = workspaces.changeRole({
      workspaceId: id,
      actorUserId: actors[role],
      targetUserId: target,
      role: 'recruiter',
    });
    if (result === 'changed') await change;
    else await expect(change).rejects.toThrow(expect.objectContaining({ code: 'forbidden' }));
    expect((await workspaces.getMembership(target, id))?.role).toBe(result === 'changed' ? 'recruiter' : 'interviewer');
    // AIV-P0-013: a role change is audited in its transaction; a refused one leaves no entry.
    // SAFETY: mutation check: removed store.audit from changeRole -> the admin row failed (no entry)
    const entries = await audit.listFor(id, { type: 'member', id: target });
    expect(entries).toEqual(
      result === 'changed'
        ? [
            expect.objectContaining({
              action: 'member.role_changed',
              actor: { type: 'user', id: ALEX },
              before: { role: 'interviewer' },
              after: { role: 'recruiter' },
            }),
          ]
        : [],
    );
  });
});

// AIV-P0-010: the request context. Jobs do not exist yet (AIV-P1-005), so "lists jobs" lists the workspace's members.
const currentSetting = async (tx: Parameters<Parameters<typeof withWorkspace>[2]>[0]) =>
  (await tx.execute<{ id: string }>(sql`select current_setting('app.workspace_id') as id`))[0]?.id;

describe("Scenario: Requests run in the user's active workspace", () => {
  it('an active recruiter of W1 runs with app.workspace_id = W1 and sees only W1 rows', async () => {
    const w1 = (await newWorkspace('Context W1')).id;
    await newWorkspace('Context W2');
    await addMember(w1, user(41), 'recruiter');
    const seen = await workspaces.withWorkspace({ userId: user(41) }, w1, async ({ tx, role }) => {
      const rows = await tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.member`);
      return { role, setting: await currentSetting(tx), workspaces: new Set(rows.map((r) => r.workspace_id)) };
    });
    expect(seen).toEqual({ role: 'recruiter', setting: w1, workspaces: new Set([w1]) });
  });
});

describe('Scenario: A forged workspace id is refused', () => {
  // SAFETY: mutation check: skipped the membership check in withWorkspace (context.ts) -> this test failed (the handler ran)
  it('a member of W1 only, sending W2, gets ForbiddenError and the handler never runs', async () => {
    const w1 = (await newWorkspace('Forged W1')).id;
    const w2 = (await newWorkspace('Forged W2')).id;
    await addMember(w1, user(51), 'recruiter');
    const handler = vi.fn(async () => 'ran');
    await expect(workspaces.withWorkspace({ userId: user(51) }, w2, handler)).rejects.toBeInstanceOf(ForbiddenError);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('Scenario: Switching workspace re-checks membership', () => {
  // SAFETY: mutation check: removed the membership check in switchWorkspace -> this test failed (the active workspace became Gulf Talent Partners)
  it('"Nadia Freelance" switches to "Gulf Talent Partners", and a refused switch keeps "Nadia Freelance"', async () => {
    const nadia = { userId: user(61) };
    const own = (await newWorkspace('Nadia Freelance', nadia.userId)).id;
    const gulf = (await newWorkspace('Gulf Talent Partners')).id;
    await addMember(gulf, nadia.userId, 'recruiter');
    expect(await workspaces.activeWorkspace(nadia.userId)).toBe(own); // the creator lands in a new workspace

    await workspaces.switchWorkspace(nadia, gulf);
    const active = await workspaces.activeWorkspace(nadia.userId);
    expect(active).toBe(gulf);
    expect(await workspaces.withWorkspace(nadia, active ?? '', ({ tx }) => currentSetting(tx))).toBe(gulf);

    await workspaces.switchWorkspace(nadia, own);
    await withWorkspace(app, gulf, (tx) =>
      tx.execute(sql`update workspaces.member set status = 'removed' where user_id = ${nadia.userId}`),
    );
    await expect(workspaces.switchWorkspace(nadia, gulf)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await workspaces.activeWorkspace(nadia.userId)).toBe(own);
  });

  it('a user who never chose a workspace has none', async () => {
    expect(await workspaces.activeWorkspace(user(62))).toBeNull();
  });
});

// AIV-P1-055: the switcher's list, through the same named read of a person's own memberships.
describe('Scenario: The switcher lists my workspaces', () => {
  it('"Nadia Freelance" sees her own workspace as admin and "Gulf Talent Partners" as recruiter, oldest first', async () => {
    const nadia = user(5551);
    const own = (await newWorkspace('Nadia Freelance P1-055', nadia)).id;
    const gulf = (await newWorkspace('Gulf Talent Partners P1-055')).id;
    await addMember(gulf, nadia, 'recruiter');
    expect(await workspaces.listMyWorkspaces(nadia)).toEqual([
      {
        id: own,
        name: 'Nadia Freelance P1-055',
        type: 'in_house',
        status: 'active',
        role: 'admin',
        connectorEnabled: false,
      },
      {
        id: gulf,
        name: 'Gulf Talent Partners P1-055',
        type: 'in_house',
        status: 'active',
        role: 'recruiter',
        connectorEnabled: false,
      },
    ]);
  });

  it('a removed membership disappears from the list and cannot be switched to', async () => {
    const nadia = { userId: user(5552) };
    const own = (await newWorkspace('Nadia removed P1-055', nadia.userId)).id;
    const gulf = (await newWorkspace('Gulf removed P1-055')).id;
    await addMember(gulf, nadia.userId, 'recruiter', 'removed');
    expect((await workspaces.listMyWorkspaces(nadia.userId)).map((w) => w.id)).toEqual([own]);
    await expect(workspaces.switchWorkspace(nadia, gulf)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await workspaces.activeWorkspace(nadia.userId)).toBe(own);
  });

  // The policy alone holds: with the user filter removed from listOwnMemberships the test still passed.
  // SAFETY: mutation check: removed the user filter from listOwnMemberships and replaced policy member_own_read with USING (true) -> this test failed (W3 was listed)
  it('W3, with no membership for Nadia, is never returned', async () => {
    const nadia = user(5553);
    const own = (await newWorkspace('Nadia W3 P1-055', nadia)).id;
    const w3 = (await newWorkspace('W3 P1-055')).id;
    await addMember(w3, user(5554), 'recruiter');
    const ids = (await workspaces.listMyWorkspaces(nadia)).map((w) => w.id);
    expect(ids).toEqual([own]);
    expect(ids).not.toContain(w3);
  });
});

// AIV-P2-060: the active-workspace pointer follows membership, through the named read of a person's own memberships.
const pointer = async (userId: string) =>
  (
    await admin.execute<{ id: string }>(
      sql`select workspace_id as id from workspaces.active_workspace where user_id = ${userId}`,
    )
  )[0]?.id ?? null;
const removeAs = (adminId: string, workspaceId: string, userId: string) =>
  workspaces.withWorkspace({ userId: adminId }, workspaceId, (ctx) => workspaces.removeMember(ctx, userId));
const asUser = <T>(userId: string, work: (tx: Parameters<Parameters<typeof app.transaction>[0]>[0]) => Promise<T>) =>
  app.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.user_id', ${userId}, true)`);
    return work(tx);
  });

describe('Scenario: The active-workspace pointer follows membership', () => {
  // SAFETY: mutation check: removed clearActiveWorkspace from removeMember -> this test failed (the pointer stayed on Gulf)
  it('removed from "Gulf Talent Partners", Nadia lands on her other workspace', async () => {
    const nadia = { userId: user(63) };
    const own = (await newWorkspace('Nadia Freelance P2-060', nadia.userId)).id;
    const gulf = (await newWorkspace('Gulf Talent Partners P2-060')).id;
    await addMember(gulf, nadia.userId, 'recruiter');
    await workspaces.switchWorkspace(nadia, gulf);

    await removeAs(ALEX, gulf, nadia.userId);

    expect(await pointer(nadia.userId)).toBeNull(); // cleared with the removal, in its transaction
    expect(await workspaces.activeWorkspace(nadia.userId)).toBe(own);
    expect(await pointer(nadia.userId)).toBe(own);
  });

  it('removed from her only workspace, she has none: the no-workspace page', async () => {
    const only = (await newWorkspace('Only workspace P2-060')).id;
    await addMember(only, user(64), 'recruiter');
    await workspaces.switchWorkspace({ userId: user(64) }, only);
    await removeAs(ALEX, only, user(64));
    expect(await workspaces.activeWorkspace(user(64))).toBeNull();
  });

  // Carried from the e2e "A removed member loses access immediately" (AIV-P0-010), which now lands elsewhere.
  // SAFETY: mutation check: made withWorkspace skip the membership status check -> this test failed (the handler ran)
  it('a removed member who still names the workspace is refused, and the handler never runs', async () => {
    const gulf = (await newWorkspace('Gulf removed P2-060')).id;
    await addMember(gulf, user(68), 'interviewer');
    await removeAs(ALEX, gulf, user(68));
    const handler = vi.fn(async () => 'ran');
    await expect(workspaces.withWorkspace({ userId: user(68) }, gulf, handler)).rejects.toBeInstanceOf(ForbiddenError);
    expect(handler).not.toHaveBeenCalled();
  });

  // SAFETY: mutation check: made pickActiveWorkspace keep any stored pointer -> this test failed (it stayed on Gulf)
  it('a pointer left on a workspace she no longer belongs to moves on the next read', async () => {
    const own = (await newWorkspace('Nadia Freelance stale', user(65))).id;
    const gulf = (await newWorkspace('Gulf stale')).id;
    await addMember(gulf, user(65), 'recruiter');
    await workspaces.switchWorkspace({ userId: user(65) }, gulf);
    // Removed before this fix existed: the status changed and the pointer stayed.
    await withWorkspace(app, gulf, (tx) =>
      tx.execute(sql`update workspaces.member set status = 'removed' where user_id = ${user(65)}`),
    );
    expect(await workspaces.activeWorkspace(user(65))).toBe(own);
  });

  // The database, not convention, keeps app.user_id out of workspace transactions. A deep import: no contract can call
  // the resolver inside a workspace transaction, which is the misuse this proves impossible.
  // SAFETY: mutation check: dropped the `where ... app.workspace_id ... = ''` guard from resolveActiveWorkspace -> this test failed
  it('resolving the active workspace inside a workspace transaction throws, and nothing is widened', async () => {
    const w = (await newWorkspace('Own read guard', user(69))).id;
    await expect(withWorkspace(app, w, (tx) => resolveActiveWorkspace(tx, user(69)))).rejects.toThrow(
      'listOwnMemberships needs a transaction with no workspace open',
    );
  });

  // SAFETY: mutation check: replaced policy member_own_read with USING (true) -> this test failed (saw every member)
  it("the named read shows only the user's own memberships, with no repository filter, and writes nothing", async () => {
    const w1 = (await newWorkspace('Own read W1', user(66))).id;
    const w3 = (await newWorkspace('Own read W3')).id; // W3 has no membership for user(66)
    await addMember(w1, user(67), 'recruiter');
    const rows = await asUser(user(66), async (tx) => [
      ...(await tx.execute<{ user_id: string; workspace_id: string }>(
        sql`select user_id, workspace_id from workspaces.member`,
      )),
    ]);
    expect(rows).toEqual([{ user_id: user(66), workspace_id: w1 }]);
    expect(rows.some((r) => r.workspace_id === w3)).toBe(false);
    // Read-only: no write reaches the user's own row in a workspace that is not open.
    const updated = await asUser(user(66), (tx) =>
      tx.execute(sql`update workspaces.member set role = 'recruiter' where user_id = ${user(66)} returning 1`),
    );
    expect([...updated]).toEqual([]);
  });
});

// Scenario: Worker jobs carry their workspace (AIV-P0-010) moved with the consumer wrapper to worker.test.ts (AIV-P0-015).

// AIV-P0-906: workspace type, agency clients and job grants. Jobs do not exist yet (AIV-P1-005), so jobs are synthetic
// ids and `viewCandidate` stands in for a server action wrapped by workspaceAction('candidate.view', ..., { resource }):
// the same withWorkspace -> resource -> authorize -> handler sequence (apps/web/src/server/workspace.test.ts proves the
// wrapper runs it in that order).
const job = (n: number) => `0190d4a2-0000-7000-9000-${String(n).padStart(12, '0')}`;
const as = <T>(userId: string, workspaceId: string, fn: (ctx: WorkspaceContext) => Promise<T>) =>
  workspaces.withWorkspace({ userId }, workspaceId, fn);

const settings = (tx: WorkspaceContext['tx']) =>
  tx
    .execute<{ scope: string; jobs: string; clients: string }>(
      sql`select current_setting('app.job_scope') as scope, current_setting('app.job_ids') as jobs,
        current_setting('app.client_ids') as clients`,
    )
    .then((rows) => rows[0]);

describe('AIV-P0-906: workspace type, agency clients and job-scoped access', () => {
  const FAISAL = user(9061);
  const LINA = user(9062);
  const OMAR = user(9063);
  const RANA = user(9064); // a second recruiter, for the refused grant
  const [J1, J2, J3, J4] = [1, 2, 3, 4].map(job) as [string, string, string, string];
  let gulf: string;
  let dune: Client;
  let falcon: Client;
  const clientOf = new Map<string, string>(); // job id -> client id, as jobs.job will hold it (AIV-P1-005)
  const handler = vi.fn(async (_ctx: WorkspaceContext, input: { jobId: string }) => `read ${input.jobId}`);
  const viewCandidate = (userId: string, jobId: string) =>
    as(userId, gulf, async (ctx) => {
      // The resource comes from the stored record (here: the job's client), never from the request.
      await workspaces.authorize(ctx, 'candidate.view', { jobId, clientId: clientOf.get(jobId) ?? null });
      return handler(ctx, { jobId });
    });
  const outcome = (userId: string, jobId: string) =>
    viewCandidate(userId, jobId).then(
      () => 'allowed',
      (error: unknown) => (error instanceof ForbiddenError ? '403' : `threw ${String(error)}`),
    );

  beforeAll(async () => {
    gulf = (await newWorkspace('Gulf Talent Partners')).id;
    await addMember(gulf, FAISAL, 'hiring_owner');
    await addMember(gulf, LINA, 'interviewer');
    await addMember(gulf, OMAR, 'recruiter');
    await addMember(gulf, RANA, 'recruiter');
    await as(ALEX, gulf, (ctx) => workspaces.setWorkspaceType(ctx, 'agency'));
    falcon = await as(ALEX, gulf, (ctx) => workspaces.addClient(ctx, 'Falcon Pay'));
    dune = await as(OMAR, gulf, (ctx) => workspaces.addClient(ctx, 'Dune Logistics'));
    clientOf.set(J1, dune.id).set(J2, falcon.id).set(J4, dune.id);
    await as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: FAISAL, clientId: dune.id }));
    await as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, jobId: J1 }));
  });

  describe('Scenario: A workspace is in-house unless set to agency', () => {
    it('"Demo Hiring Co" is an in-house team and adding a client to it is refused', async () => {
      const { id } = await newWorkspace('Demo Hiring Co');
      expect((await as(ALEX, id, (ctx) => workspaces.getWorkspace(ctx)))?.type).toBe('in_house');
      await expect(as(ALEX, id, (ctx) => workspaces.addClient(ctx, 'Falcon Pay'))).rejects.toThrow(
        new WorkspaceError('not_agency'),
      );
      await expect(as(ALEX, id, (ctx) => workspaces.addClient(ctx, 'Falcon Pay'))).rejects.toThrow(
        'Only agency workspaces have clients.',
      );
    });

    it('an agency with clients cannot become in-house; the type change is audited', async () => {
      await expect(as(ALEX, gulf, (ctx) => workspaces.setWorkspaceType(ctx, 'in_house'))).rejects.toThrow(
        new WorkspaceError('has_clients'),
      );
      expect((await as(ALEX, gulf, (ctx) => workspaces.getWorkspace(ctx)))?.type).toBe('agency');
      expect(await audit.listFor(gulf, { type: 'workspace', id: gulf })).toContainEqual(
        expect.objectContaining({
          action: 'workspace.type_changed',
          actor: { type: 'user', id: ALEX },
          before: { type: 'in_house' },
          after: { type: 'agency' },
        }),
      );
    });

    it('only an admin sets the type', async () => {
      await expect(as(OMAR, gulf, (ctx) => workspaces.setWorkspaceType(ctx, 'in_house'))).rejects.toBeInstanceOf(
        ForbiddenError,
      );
    });
  });

  describe('Scenario: An agency adds clients', () => {
    it('both clients are listed, and "falcon pay" again is refused', async () => {
      const names = (await as(ALEX, gulf, (ctx) => workspaces.listClients(ctx))).map((c) => c.name);
      expect(names).toEqual(['Dune Logistics', 'Falcon Pay']);
      await expect(as(ALEX, gulf, (ctx) => workspaces.addClient(ctx, 'falcon pay'))).rejects.toThrow(
        'A client with this name already exists.',
      );
      await expect(as(ALEX, gulf, (ctx) => workspaces.renameClient(ctx, dune.id, ' FALCON PAY '))).rejects.toThrow(
        new WorkspaceError('client_exists'),
      );
      expect(await audit.listFor(gulf, { type: 'client', id: dune.id })).toEqual([
        expect.objectContaining({ action: 'client.added', actor: { type: 'user', id: OMAR } }),
      ]);
    });

    it('renaming and archiving are audited; hiring owners and interviewers cannot manage clients', async () => {
      const temp = await as(ALEX, gulf, (ctx) => workspaces.addClient(ctx, 'Oasis Retail'));
      await as(OMAR, gulf, (ctx) => workspaces.renameClient(ctx, temp.id, 'Oasis Retail Group'));
      await as(ALEX, gulf, (ctx) => workspaces.archiveClient(ctx, temp.id));
      const stored = (await as(ALEX, gulf, (ctx) => workspaces.listClients(ctx))).find((c) => c.id === temp.id);
      expect(stored).toMatchObject({ name: 'Oasis Retail Group', archivedAt: expect.any(Date) });
      expect((await audit.listFor(gulf, { type: 'client', id: temp.id })).map((e) => e.action)).toEqual([
        'client.added',
        'client.renamed',
        'client.archived',
      ]);
      // SAFETY: mutation check: dropped the archivedAt check in grantJobAccess -> this test failed (the grant was stored)
      await expect(
        as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, clientId: temp.id })),
      ).rejects.toThrow(new WorkspaceError('client_not_found'));
      for (const userId of [FAISAL, LINA])
        await expect(as(userId, gulf, (ctx) => workspaces.addClient(ctx, 'Mirage Labs'))).rejects.toBeInstanceOf(
          ForbiddenError,
        );
    });
  });

  describe("Scenario: A hiring owner cannot read another client's job or candidates", () => {
    // SAFETY: mutation check: grantsCover ignored the client (`g.jobId === jobId` only) -> this test failed (J1 was 403)
    // SAFETY: mutation check: grantsCover matched any client grant (`g.clientId != null`) -> this test failed (J2 was allowed)
    it("Faisal, granted all of Dune Logistics' jobs, gets 403 on J2 (Falcon Pay) and no read; J1 is allowed", async () => {
      handler.mockClear();
      expect(await outcome(FAISAL, J2)).toBe('403');
      expect(handler).not.toHaveBeenCalled();
      expect(await outcome(FAISAL, J1)).toBe('allowed');
      expect(handler).toHaveBeenCalledTimes(1);
    });
  });

  describe("Scenario: A client grant covers that client's new jobs", () => {
    it('a new job J3 for Dune Logistics opens for Faisal without a new grant', async () => {
      clientOf.set(J3, dune.id);
      expect(await outcome(FAISAL, J3)).toBe('allowed');
    });
  });

  describe('Scenario: An interviewer granted one job sees only that job', () => {
    it('Lina, granted J1 only, gets 403 on J4 of the same client', async () => {
      expect(await outcome(LINA, J1)).toBe('allowed');
      expect(await outcome(LINA, J4)).toBe('403');
    });
  });

  describe('Scenario: Admins and recruiters are not job-scoped', () => {
    it('Omar, a recruiter with no grants, opens J1 and J2', async () => {
      expect([await outcome(OMAR, J1), await outcome(OMAR, J2)]).toEqual(['allowed', 'allowed']);
    });
  });

  describe('Scenario: Grants are only for hiring owners and interviewers', () => {
    // SAFETY: mutation check: removed the JOB_SCOPED_ROLES check in grantJobAccess -> this test failed (the grant was stored)
    it('granting J1 to a recruiter is refused and stores nothing', async () => {
      await expect(
        as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: RANA, jobId: J1 })),
      ).rejects.toThrow('Only hiring owners and interviewers get job access.');
      const grants = await as(ALEX, gulf, (ctx) => workspaces.listJobGrants(ctx));
      expect(grants.filter((g) => g.userId === RANA)).toEqual([]);
    });

    it('only an admin grants; hiring owners and interviewers cannot list grants', async () => {
      await expect(
        as(OMAR, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, jobId: J2 })),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(as(FAISAL, gulf, (ctx) => workspaces.listJobGrants(ctx))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });

  describe('Scenario: Revoking a grant takes effect on the next request', () => {
    it("Lina's next request to J1 after the revocation is 403, and the audit log records who and when", async () => {
      const panel = user(9065);
      await addMember(gulf, panel, 'interviewer');
      await as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: panel, jobId: J1 }));
      // Granting twice changes nothing.
      await as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: panel, jobId: J1 }));
      const grants = (await as(ALEX, gulf, (ctx) => workspaces.listJobGrants(ctx))).filter((g) => g.userId === panel);
      expect(grants).toEqual([expect.objectContaining({ jobId: J1, clientId: null, grantedBy: ALEX })]);
      expect(await outcome(panel, J1)).toBe('allowed');

      await as(ALEX, gulf, (ctx) => workspaces.revokeJobAccess(ctx, grants[0]?.id ?? ''));
      expect(await outcome(panel, J1)).toBe('403');
      const entries = await audit.listFor(gulf, { type: 'member', id: panel });
      expect(entries.map((e) => e.action)).toEqual(['job_access.granted', 'job_access.revoked']);
      expect(entries[1]).toMatchObject({
        actor: { type: 'user', id: ALEX },
        before: { grantId: grants[0]?.id, jobId: J1, clientId: null },
        occurredAt: expect.any(Date),
      });
    });
  });

  describe('Changing a role to admin or recruiter deletes the grants', () => {
    it('a hiring owner made recruiter loses their grants, and made hiring owner again starts with none', async () => {
      const huda = user(9066);
      await addMember(gulf, huda, 'hiring_owner');
      await as(ALEX, gulf, (ctx) => workspaces.grantJobAccess(ctx, { userId: huda, clientId: falcon.id }));
      const grantsOf = async () =>
        (await as(ALEX, gulf, (ctx) => workspaces.listJobGrants(ctx))).filter((g) => g.userId === huda);
      expect(await grantsOf()).toHaveLength(1);
      await workspaces.changeRole({ workspaceId: gulf, actorUserId: ALEX, targetUserId: huda, role: 'recruiter' });
      expect(await grantsOf()).toEqual([]);
      // SAFETY: mutation check: removed the job_access.revoked entries from changeRole -> this test failed
      expect((await audit.listFor(gulf, { type: 'member', id: huda })).map((e) => e.action)).toEqual([
        'job_access.granted',
        'job_access.revoked',
        'member.role_changed',
      ]);
      await workspaces.changeRole({ workspaceId: gulf, actorUserId: ALEX, targetUserId: huda, role: 'hiring_owner' });
      expect(await grantsOf()).toEqual([]);
      expect(await outcome(huda, J2)).toBe('403');
    });
  });

  describe('The job-scope settings for row-level security (ADR-005 point 6)', () => {
    // SAFETY: mutation check: set app.job_scope to 'all' for every role in withWorkspace -> this test failed (Lina got 'all')
    it('are set per role from the grants, as uuid arrays', async () => {
      expect(await as(LINA, gulf, ({ tx }) => settings(tx))).toEqual({
        scope: 'granted',
        jobs: `{${J1}}`,
        clients: '{}',
      });
      expect(await as(FAISAL, gulf, ({ tx }) => settings(tx))).toEqual({
        scope: 'granted',
        jobs: '{}',
        clients: `{${dune.id}}`,
      });
      expect(await as(OMAR, gulf, ({ tx }) => settings(tx))).toEqual({ scope: 'all', jobs: '{}', clients: '{}' });
      const [cast] = await as(FAISAL, gulf, ({ tx }) =>
        tx.execute<{ ok: boolean }>(
          sql`select ${dune.id}::uuid = any(nullif(current_setting('app.client_ids', true), '')::uuid[]) as ok`,
        ),
      );
      expect(cast?.ok).toBe(true);
    });

    // SAFETY: mutation check: set_config(..., false) for app.job_scope -> this test failed (the setting outlived the transaction)
    it('are transaction-local: the same pooled connection reads them empty afterwards', async () => {
      await as(LINA, gulf, ({ tx }) => settings(tx));
      const [after] = await app.execute<{ scope: string | null; jobs: string | null }>(
        sql`select current_setting('app.job_scope', true) as scope, current_setting('app.job_ids', true) as jobs`,
      );
      expect([after?.scope ?? '', after?.jobs ?? '']).toEqual(['', '']);
    });
  });

  describe('Scenario: Clients and grants never cross workspaces', () => {
    let w1: string;
    let w2Client: string;

    beforeAll(async () => {
      w1 = (await newWorkspace('Isolation W1')).id;
      await addMember(w1, LINA, 'interviewer');
      await as(ALEX, w1, (ctx) => workspaces.setWorkspaceType(ctx, 'agency'));
      const own = await as(ALEX, w1, (ctx) => workspaces.addClient(ctx, 'Falcon Pay'));
      await as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, clientId: own.id }));
      w2Client = falcon.id; // gulf is W2: it has clients and grants
    });

    // SAFETY: mutation check: replaced policy client_tenant_isolation with USING (true) -> this test failed (saw Gulf's clients)
    // SAFETY: mutation check: dropped policy client_tenant_isolation -> this scenario failed (default deny refused the inserts)
    it('a query on workspaces.client with no WHERE clause in W1 returns only W1 rows', async () => {
      const rows = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.client`),
      );
      expect(rows.map((r) => r.workspace_id)).toEqual([w1]);
    });

    // SAFETY: mutation check: replaced policy job_grant_tenant_isolation with USING (true) -> this test failed (saw Gulf's grants)
    // SAFETY: mutation check: dropped policy job_grant_tenant_isolation -> this scenario failed (default deny refused the inserts)
    it('a query on workspaces.job_grant with no WHERE clause in W1 returns only W1 rows', async () => {
      const rows = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.job_grant`),
      );
      expect(rows.map((r) => r.workspace_id)).toEqual([w1]);
    });

    it("a W1 grant naming W2's client is refused by the workspace-keyed foreign key", async () => {
      await expect(
        withWorkspace(app, w1, (tx) =>
          tx.execute(sql`insert into workspaces.job_grant (id, workspace_id, user_id, client_id, granted_by)
            values (${user(9067)}, ${w1}, ${LINA}, ${w2Client}, ${ALEX})`),
        ),
      ).rejects.toThrow(expect.objectContaining({ code: '23503' }));
      await expect(
        as(ALEX, w1, (ctx) => workspaces.grantJobAccess(ctx, { userId: LINA, clientId: w2Client })),
      ).rejects.toThrow(new WorkspaceError('client_not_found'));
    });

    it.each([
      ['neither a job nor a client', null, null],
      ['both a job and a client', job(9), 'own'],
    ])('a grant naming %s is refused by the check constraint', async (_label, jobId, clientKind) => {
      const [own] = await as(ALEX, w1, (ctx) => workspaces.listClients(ctx));
      const clientId = clientKind ? (own?.id ?? null) : null;
      await expect(
        withWorkspace(app, w1, (tx) =>
          tx.execute(sql`insert into workspaces.job_grant (id, workspace_id, user_id, job_id, client_id, granted_by)
            values (${user(9068)}, ${w1}, ${LINA}, ${jobId}, ${clientId}, ${ALEX})`),
        ),
      ).rejects.toThrow(expect.objectContaining({ code: '23514', constraint: 'job_grant_target_check' }));
    });
  });
});

const settingsEntries = (workspaceId: string) => audit.listFor(workspaceId, { type: 'workspace', id: workspaceId });

describe('AIV-P1-051: workspace settings with approved defaults', () => {
  const RECRUITER = user(5101);
  const OWNER = user(5102);
  const PANEL = user(5103);
  let w1: string;
  let w2: string;

  beforeAll(async () => {
    w1 = (await newWorkspace('Settings W1')).id;
    w2 = (await newWorkspace('Settings W2')).id;
    await addMember(w1, RECRUITER, 'recruiter');
    await addMember(w1, OWNER, 'hiring_owner');
    await addMember(w1, PANEL, 'interviewer');
  });

  it('Scenario: A new workspace gets every approved default', async () => {
    const { id } = await newWorkspace('Demo Hiring Co');
    expect(await as(ALEX, id, (ctx) => workspaces.getSettings(ctx))).toEqual(DEFAULT_SETTINGS);
    expect(DEFAULT_SETTINGS).toMatchObject({ clientShareLinkDays: 14, sessionIdleHours: 12, pilotPassLinePercent: 70 });
  });

  // SAFETY: mutation check: removed store.audit from updateSettings -> this test failed (no settings entry)
  it('Scenario: An admin changes a setting and it is audited', async () => {
    const saved = await as(ALEX, w1, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 7 }));
    expect(saved).toEqual({ ...DEFAULT_SETTINGS, clientShareLinkDays: 7 });
    expect(await as(RECRUITER, w1, (ctx) => workspaces.getSettings(ctx))).toEqual(saved);
    const changes = (await settingsEntries(w1)).filter((e) => e.action === 'workspace.settings_changed');
    expect(changes).toHaveLength(1);
    const [entry] = changes;
    expect(entry).toMatchObject({
      actor: { type: 'user', id: ALEX },
      before: { clientShareLinkDays: 14 },
      after: { clientShareLinkDays: 7 },
    });
    expect(entry?.occurredAt).toBeInstanceOf(Date);
  });

  it('a patch that changes nothing writes no audit entry', async () => {
    const before = (await settingsEntries(w1)).length;
    await as(ALEX, w1, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 7 }));
    expect(await settingsEntries(w1)).toHaveLength(before);
  });

  // SAFETY: mutation check: used the patch without parseSettingsPatch -> every row failed (the value was saved)
  it.each([
    ['clientShareLinkDays', 0, 1, 30],
    ['sessionIdleHours', 24, 1, 12],
    ['evidenceFollowUpMax', 5, 0, 3],
    ['pilotPassLinePercent', 40, 50, 95],
  ] as const)('Scenario Outline: %s = %i is refused, nothing saved or audited', async (key, value, min, max) => {
    const [stored, entries] = [await as(ALEX, w1, (ctx) => workspaces.getSettings(ctx)), await settingsEntries(w1)];
    await expect(as(ALEX, w1, (ctx) => workspaces.updateSettings(ctx, { [key]: value }))).rejects.toThrow(
      new SettingsError(`${key} must be between ${min} and ${max}`),
    );
    expect(await as(ALEX, w1, (ctx) => workspaces.getSettings(ctx))).toEqual(stored);
    expect(await settingsEntries(w1)).toHaveLength(entries.length);
  });

  // SAFETY: mutation check: removed authorize from updateSettings -> the recruiter, hiring_owner and interviewer rows failed (changed)
  it.each([
    ['admin', 'changed', ALEX],
    ['recruiter', '403', RECRUITER],
    ['hiring_owner', '403', OWNER],
    ['interviewer', '403', PANEL],
  ])('Scenario Outline: a member with role %s updating a setting gets "%s"', async (_role, expected, userId) => {
    const result = await as(userId, w1, (ctx) => workspaces.updateSettings(ctx, { invitationDays: 10 })).then(
      () => 'changed',
      (error: unknown) => (error instanceof ForbiddenError ? '403' : String(error)),
    );
    expect(result).toBe(expected);
  });

  // SAFETY: mutation check: dropped policy settings_tenant_isolation -> this test failed (default deny refused the W1 write)
  // SAFETY: mutation check: replaced policy settings_tenant_isolation with USING (true) -> this test failed (saw both rows)
  it("Scenario: Another workspace's settings are invisible at the database", async () => {
    await as(ALEX, w2, (ctx) => workspaces.updateSettings(ctx, { mergeUndoDays: 60 }));
    const rows = await withWorkspace(app, w1, (tx) =>
      tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.settings`),
    );
    expect(rows.map((r) => r.workspace_id)).toEqual([w1]);
    expect([...(await app.execute(sql`select * from workspaces.settings`))]).toEqual([]);
  });

  // The rule that issued links keep their expiry is tested where links are issued (AIV-P2-013): here, a read returns
  // the value in force at the time of the call, and nothing is cached.
  it('Scenario: A change applies going forward only (getSettings reads at call time)', async () => {
    const { id } = await newWorkspace('Forward Only Co');
    const issuedWith = await as(ALEX, id, (ctx) => workspaces.getSettings(ctx));
    await as(ALEX, id, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 7 }));
    expect(issuedWith.clientShareLinkDays).toBe(14);
    expect((await as(ALEX, id, (ctx) => workspaces.getSettings(ctx))).clientShareLinkDays).toBe(7);
  });
});

const connectorEntries = async (workspaceId: string) =>
  (await settingsEntries(workspaceId)).filter((e) => e.action.startsWith('workspace.connector_'));

// AIV-P1-227 (ADR-021 point 2): ChatGPT and Claude are off by default; only an admin turns them on or off, with a
// reason, audited last as its own action and never as a settings change.
describe('AIV-P1-227: a workspace admin turns ChatGPT and Claude on or off', () => {
  const RECRUITER = user(5271); // Zaid Recruiter
  const OWNER = user(5272); // Hana Owner
  const PANEL = user(5273); // Rami Panel
  let meridian: string;

  beforeAll(async () => {
    meridian = (await newWorkspace('Meridian Talent P1-227')).id;
    await addMember(meridian, RECRUITER, 'recruiter');
    await addMember(meridian, OWNER, 'hiring_owner');
    await addMember(meridian, PANEL, 'interviewer');
  });

  it('Scenario: A new workspace starts with the connector off', async () => {
    expect((await as(RECRUITER, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(false);
  });

  // SAFETY: mutation check: removed authorize from setConnector -> the recruiter, hiring_owner and interviewer rows failed (turned on)
  it.each([
    ['recruiter', RECRUITER],
    ['hiring_owner', OWNER],
    ['interviewer', PANEL],
  ])('Scenario Outline: a %s turning it on is refused with 403 and the setting stays off', async (_role, userId) => {
    await expect(
      as(userId, meridian, (ctx) => workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked' })),
    ).rejects.toBeInstanceOf(ForbiddenError);
    expect((await as(ALEX, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(false);
    expect(await connectorEntries(meridian)).toEqual([]);
  });

  it('a change with no reason is refused, nothing saved or audited', async () => {
    await expect(
      as(ALEX, meridian, (ctx) => workspaces.setConnector(ctx, { enabled: true, reason: '  ' })),
    ).rejects.toBeInstanceOf(SettingsError);
    expect((await as(ALEX, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(false);
  });

  it('no settings patch turns it on', async () => {
    const patch = { connectorEnabled: true } as Parameters<WorkspacesContract['updateSettings']>[1];
    await expect(as(ALEX, meridian, (ctx) => workspaces.updateSettings(ctx, patch))).rejects.toBeInstanceOf(
      SettingsError,
    );
  });

  // SAFETY: mutation check: wrote the audit entry before writeSettings and swallowed its failure -> this test failed (turned on with nothing on record)
  it('the audit write is last in its transaction: when it fails, the connector stays off', async () => {
    const failing = createWorkspaces(app, { ...audit, record: async () => Promise.reject(new Error('audit down')) });
    await expect(
      failing.withWorkspace({ userId: ALEX }, meridian, (ctx) =>
        failing.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked for it' }),
      ),
    ).rejects.toThrow('audit down');
    expect((await as(ALEX, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(false);
  });

  it('Scenario: The admin turns it on, then off; each change is audited with the actor, time and reason', async () => {
    const before = (await settingsEntries(meridian)).length;
    const on = await as(ALEX, meridian, (ctx) =>
      workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked for it' }),
    );
    expect(on.connectorEnabled).toBe(true);
    expect((await as(RECRUITER, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(true);
    // Turning it on again changes nothing and writes nothing.
    await as(ALEX, meridian, (ctx) => workspaces.setConnector(ctx, { enabled: true, reason: 'Again' }));
    await as(ALEX, meridian, (ctx) => workspaces.setConnector(ctx, { enabled: false, reason: 'Pilot paused' }));
    expect((await as(ALEX, meridian, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(false);
    // Only the two connector entries: no generic settings change is written alongside.
    const added = (await settingsEntries(meridian)).slice(before);
    expect(added.map((e) => [e.action, e.actor, e.note])).toEqual([
      ['workspace.connector_enabled', { type: 'user', id: ALEX }, 'Pilot recruiters asked for it'],
      ['workspace.connector_disabled', { type: 'user', id: ALEX }, 'Pilot paused'],
    ]);
    expect(added.every((e) => e.occurredAt instanceof Date)).toBe(true);
  });

  it('a settings save keeps the connector as it is', async () => {
    const { id } = await newWorkspace('Connector Keep Co');
    await as(ALEX, id, (ctx) => workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot recruiters asked' }));
    await as(ALEX, id, (ctx) => workspaces.updateSettings(ctx, { clientShareLinkDays: 7 }));
    expect((await as(ALEX, id, (ctx) => workspaces.getSettings(ctx))).connectorEnabled).toBe(true);
  });

  it("listMyWorkspaces says where it is on, read in each workspace's own scope", async () => {
    const ayesha = user(5274);
    const own = (await newWorkspace('Ayesha Own P1-227', ayesha)).id;
    await addMember(meridian, ayesha, 'recruiter');
    await as(ALEX, meridian, (ctx) => workspaces.setConnector(ctx, { enabled: true, reason: 'Pilot on again' }));
    expect(
      (await workspaces.listMyWorkspaces(ayesha)).map(({ id, connectorEnabled }) => ({ id, connectorEnabled })),
    ).toEqual([
      { id: own, connectorEnabled: false },
      { id: meridian, connectorEnabled: true },
    ]);
  });
});

describe('AIV-P1-003: invitations to the workspace and to its jobs', () => {
  const OMAR = user(1031); // admin of the agency
  const NADIA = user(1032);
  const FAISAL = user(1033);
  const LINA = user(1034);
  const RANA = user(1035); // a recruiter of the agency
  const HUDA = user(1036);
  const [STAFF_BACKEND, PM_PAYMENTS] = [job(1031), job(1032)] as [string, string];
  let gulf: string;
  let dune: Client;
  let falcon: Client;
  const asOmar = <T>(fn: (ctx: WorkspaceContext) => Promise<T>) => as(OMAR, gulf, fn);
  const invite = (email: string, role: Role, access: { jobIds?: string[]; clientIds?: string[] } = {}) =>
    asOmar((ctx) => workspaces.inviteMember(ctx, { email, role, title: null, jobIds: [], clientIds: [], ...access }));
  // AIV-P1-205: an invitation made with no email alongside, so its link is the admin's to send.
  const linkInvite = () => invite('hassan@example.com', 'hiring_owner', { jobIds: [STAFF_BACKEND] });
  const openJob = (userId: string, jobId: string, clientId: string) =>
    as(userId, gulf, (ctx) => workspaces.authorize(ctx, 'job.view', { jobId, clientId })).then(
      () => 'allowed',
      (error: unknown) => (error instanceof ForbiddenError ? '403' : `threw ${String(error)}`),
    );
  const listed = () => asOmar((ctx) => workspaces.listInvitations(ctx));
  const tryAccept = (token: string) => workspaces.acceptInvitation({ userId: HUDA, email: 'huda@example.com' }, token);
  const rawInvitationInsert = (role: Role, jobIds: ReturnType<typeof sql>) =>
    withWorkspace(app, gulf, (tx) =>
      tx.execute(sql`insert into workspaces.invitation (id, workspace_id, email, role, job_ids, token_hash, invited_by, expires_at)
        values (gen_random_uuid(), ${gulf}, 'huda@example.com', ${role}, ${jobIds}, gen_random_uuid()::text, ${OMAR}, now())`),
    );

  beforeAll(async () => {
    gulf = (await newWorkspace('Gulf Talent Partners', OMAR)).id;
    await addMember(gulf, RANA, 'recruiter');
    await asOmar((ctx) => workspaces.setWorkspaceType(ctx, 'agency'));
    falcon = await asOmar((ctx) => workspaces.addClient(ctx, 'Falcon Pay'));
    dune = await asOmar((ctx) => workspaces.addClient(ctx, 'Dune Logistics'));
  });

  describe("Scenario: Invite a client's hiring owner to that client's jobs", () => {
    it('stores an invitation that expires in 7 days, listed with its role and client', async () => {
      const before = Date.now();
      const { invitation } = await asOmar((ctx) =>
        workspaces.inviteMember(ctx, {
          email: 'faisal@example.com',
          role: 'hiring_owner',
          title: 'Head of Engineering, Dune Logistics',
          jobIds: [],
          clientIds: [dune.id],
        }),
      );
      const days = (invitation.expiresAt.getTime() - before) / 86_400_000;
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThan(7.01);
      expect(await listed()).toContainEqual(
        expect.objectContaining({ email: 'faisal@example.com', role: 'hiring_owner', clientIds: [dune.id] }),
      );
    });

    // SAFETY: mutation check: swallowed the error from alongside in inviteMember -> this test failed (the invitation was kept)
    it('queues its invitation email in the same transaction; a failed queue stores no invitation', async () => {
      const notifications = createNotifications({
        encryptionKey: randomBytes(32).toString('base64'),
        origin: 'https://credalent.example',
        synthetic: true,
      });
      const sender = { name: 'Omar Agency', shortName: 'Omar', email: 'omar.agency@example.com', workspace: 'Gulf' };
      const input = {
        email: 'faisal@example.com',
        role: 'hiring_owner',
        title: null,
        jobIds: [],
        clientIds: [dune.id],
      };
      const { invitation } = await asOmar((ctx) =>
        workspaces.inviteMember(ctx, { ...input, role: 'hiring_owner' }, async (sent, token) => {
          await notifications.queueEmail(ctx, {
            template: 'member-invitation',
            to: sent.email,
            causedBy: sent.id,
            sender,
            data: {
              role: sent.role,
              scope: "all of Dune Logistics' jobs",
              expiresAt: sent.expiresAt,
              link: `https://credalent.example/invite?token=${encodeURIComponent(token)}`,
            },
          });
        }),
      );
      const queued = await withWorkspace(app, gulf, (tx) =>
        tx.execute(sql`select template from notifications.message where caused_by = ${invitation.id}`),
      );
      expect([...queued]).toEqual([{ template: 'member-invitation' }]);

      const count = (await listed()).length;
      await expect(
        asOmar((ctx) =>
          workspaces.inviteMember(ctx, { ...input, role: 'hiring_owner' }, async () => {
            throw new Error('email refused');
          }),
        ),
      ).rejects.toThrow('email refused');
      expect(await listed()).toHaveLength(count);
    });

    // SAFETY: mutation check: stored the token itself as token_hash -> this test failed (the token was in the row)
    it('keeps only the hash of the link token', async () => {
      const { invitation, token } = await invite('huda@example.com', 'hiring_owner', { clientIds: [falcon.id] });
      const [row] = await withWorkspace(app, gulf, (tx) =>
        tx.execute<Record<string, unknown>>(sql`select * from workspaces.invitation where id = ${invitation.id}`),
      );
      expect(JSON.stringify(row)).not.toContain(token.split('.')[1]);
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
    });
  });

  it('Scenario: Invite an interviewer to one job: the invitation names only that job', async () => {
    const { invitation } = await invite('lina@example.com', 'interviewer', { jobIds: [STAFF_BACKEND] });
    expect(invitation).toMatchObject({ jobIds: [STAFF_BACKEND], clientIds: [] });
  });

  describe('Scenario: A hiring owner or interviewer needs at least one job', () => {
    // SAFETY: mutation check: removed the jobs_required throw in assertAccessFitsRole -> this test failed (the database refused it instead)
    it('is refused with "Choose the jobs this person works on." and no invitation is created', async () => {
      const count = (await listed()).length;
      await expect(invite('huda@example.com', 'hiring_owner')).rejects.toThrow(new WorkspaceError('jobs_required'));
      expect(await listed()).toHaveLength(count);
    });

    // SAFETY: mutation check: dropped constraint invitation_access_check -> this test failed (both inserts succeeded)
    it('the check constraint refuses a hiring owner invitation without jobs, and a recruiter one with jobs', async () => {
      await expect(rawInvitationInsert('hiring_owner', sql`'{}'::uuid[]`)).rejects.toThrow(
        expect.objectContaining({ code: '23514', constraint: 'invitation_access_check' }),
      );
      await expect(rawInvitationInsert('recruiter', sql`array[${STAFF_BACKEND}]::uuid[]`)).rejects.toThrow(
        expect.objectContaining({ code: '23514', constraint: 'invitation_access_check' }),
      );
    });
  });

  describe('Scenario: Accepting joins the workspace with the invited role and jobs', () => {
    let token: string;
    let invitationId: string;

    beforeAll(async () => {
      const sent = await invite('faisal@example.com', 'hiring_owner', { clientIds: [dune.id] });
      token = sent.token;
      invitationId = sent.invitation.id;
    });

    it('a different signed-in email is refused and nothing changes', async () => {
      await expect(workspaces.acceptInvitation({ userId: HUDA, email: 'huda@example.com' }, token)).rejects.toThrow(
        new WorkspaceError('invitation_email'),
      );
      expect(await workspaces.getMembership(HUDA, gulf)).toBeNull();
    });

    // SAFETY: mutation check: removed insertGrant from acceptInvitation -> this test failed (Staff Backend Engineer was 403)
    // SAFETY: mutation check: removed store.audit from acceptInvitation -> this test failed (no acceptance entry)
    it("makes them a hiring owner who opens Dune's job and gets 403 on Falcon Pay's, with the acceptance audited", async () => {
      await workspaces.acceptInvitation({ userId: FAISAL, email: 'Faisal@Example.com' }, token);
      expect(await workspaces.getMembership(FAISAL, gulf)).toMatchObject({ role: 'hiring_owner', status: 'active' });
      expect(await workspaces.activeWorkspace(FAISAL)).toBe(gulf);
      expect(await openJob(FAISAL, STAFF_BACKEND, dune.id)).toBe('allowed');
      expect(await openJob(FAISAL, PM_PAYMENTS, falcon.id)).toBe('403');
      expect(await audit.listFor(gulf, { type: 'invitation', id: invitationId })).toContainEqual(
        expect.objectContaining({ action: 'invitation.accepted', actor: { type: 'user', id: FAISAL } }),
      );
    });

    // One transaction: PostgreSQL aborts it at the failed grant, so even a swallowed error cannot leave the member.
    it('a failing grant leaves no member and the invitation open', async () => {
      const doomed = job(1039);
      const { token: broken, invitation } = await invite('huda@example.com', 'hiring_owner', { jobIds: [doomed] });
      // A grant the database refuses, after the member row is written: the whole acceptance must roll back. sql.raw:
      // a CHECK constraint takes no bind parameter; `doomed` is a test constant.
      await admin.execute(
        sql`alter table workspaces.job_grant add constraint test_refuse_grant check (job_id is distinct from ${sql.raw(`'${doomed}'`)}::uuid)`,
      );
      try {
        await expect(
          workspaces.acceptInvitation({ userId: HUDA, email: 'huda@example.com' }, broken),
        ).rejects.toThrow();
      } finally {
        await admin.execute(sql`alter table workspaces.job_grant drop constraint test_refuse_grant`);
      }
      const members = await withWorkspace(app, gulf, (tx) =>
        tx.execute(sql`select 1 from workspaces.member where user_id = ${HUDA}`),
      );
      expect(members).toHaveLength(0);
      expect((await workspaces.findInvitation(broken))?.state).toBe('open');
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
    });
  });

  // SAFETY: mutation check: removed the status check in acceptInvitation -> this test failed (Huda joined the suspended workspace)
  it('a suspended workspace takes no new members: accepting is refused and nothing changes', async () => {
    const admin1 = user(1041);
    const paused = (await newWorkspace('Paused agency', admin1)).id;
    const { token } = await as(admin1, paused, (ctx) =>
      workspaces.inviteMember(ctx, {
        email: 'huda@example.com',
        role: 'recruiter',
        title: null,
        jobIds: [],
        clientIds: [],
      }),
    );
    await admin.execute(sql`update workspaces.workspace set status = 'suspended' where id = ${paused}`);
    await expect(workspaces.acceptInvitation({ userId: HUDA, email: 'huda@example.com' }, token)).rejects.toThrow(
      WorkspacePausedError,
    );
    expect(await workspaces.getMembership(HUDA, paused)).toBeNull();
    expect((await workspaces.findInvitation(token))?.state).toBe('open');
  });

  // SAFETY: mutation check: dropped the archivedAt filter in acceptInvitation -> this test failed (Falcon Pay was granted)
  // SAFETY: mutation check: removed the job_access.granted audit in acceptInvitation -> this test failed (no entry)
  it("accepting grants each job and client, audited, but not an archived client's jobs", async () => {
    const admin2 = user(1042);
    const member = user(1043);
    const agency = (await newWorkspace('Archive agency', admin2)).id;
    const asAdmin = <T>(fn: (ctx: WorkspaceContext) => Promise<T>) => as(admin2, agency, fn);
    await asAdmin((ctx) => workspaces.setWorkspaceType(ctx, 'agency'));
    const kept = await asAdmin((ctx) => workspaces.addClient(ctx, 'Dune Logistics'));
    const archived = await asAdmin((ctx) => workspaces.addClient(ctx, 'Falcon Pay'));
    const { token } = await asAdmin((ctx) =>
      workspaces.inviteMember(ctx, {
        email: 'faisal@example.com',
        role: 'hiring_owner',
        title: null,
        jobIds: [STAFF_BACKEND],
        clientIds: [kept.id, archived.id],
      }),
    );
    await asAdmin((ctx) => workspaces.archiveClient(ctx, archived.id));
    await workspaces.acceptInvitation({ userId: member, email: 'faisal@example.com' }, token);
    const grants = (await asAdmin((ctx) => workspaces.listJobGrants(ctx))).filter((g) => g.userId === member);
    expect(grants.map((g) => g.jobId ?? g.clientId).toSorted()).toEqual([STAFF_BACKEND, kept.id].toSorted());
    const granted = (await audit.listFor(agency, { type: 'member', id: member })).filter(
      (e) => e.action === 'job_access.granted',
    );
    expect(granted).toHaveLength(2);
  });

  // SAFETY: mutation check: used a fixed 7 days in inviteMember -> this test failed (7 days, not 3)
  it("an invitation stays open for the workspace's invitationDays setting", async () => {
    const admin3 = user(1044);
    const id = (await newWorkspace('Short invites', admin3)).id;
    await as(admin3, id, (ctx) => workspaces.updateSettings(ctx, { invitationDays: 3 }));
    const before = Date.now();
    const { invitation } = await as(admin3, id, (ctx) =>
      workspaces.inviteMember(ctx, {
        email: 'huda@example.com',
        role: 'recruiter',
        title: null,
        jobIds: [],
        clientIds: [],
      }),
    );
    expect(Math.round((invitation.expiresAt.getTime() - before) / 86_400_000)).toBe(3);
  });

  it('Scenario: An existing account joins a second workspace', async () => {
    const own = (await newWorkspace('Nadia Freelance', NADIA)).id;
    const { token } = await invite('nadia@example.com', 'recruiter');
    await workspaces.acceptInvitation({ userId: NADIA, email: 'nadia@example.com' }, token);
    expect(await workspaces.getMembership(NADIA, own)).toMatchObject({ role: 'admin' });
    expect(await workspaces.getMembership(NADIA, gulf)).toMatchObject({ role: 'recruiter' });
  });

  it('Scenario: Recruiters and admins get the whole workspace; giving them jobs is refused', async () => {
    const { invitation } = await invite('omar.agency@example.com', 'recruiter');
    expect(invitation).toMatchObject({ jobIds: [], clientIds: [] });
    await expect(invite('omar.agency@example.com', 'admin', { jobIds: [STAFF_BACKEND] })).rejects.toThrow(
      new WorkspaceError('jobs_not_allowed'),
    );
  });

  // SAFETY: mutation check: skipped the revoke loop in changeJobAccess -> this test failed (Staff Backend Engineer still allowed)
  it("Scenario: Changing a member's jobs takes effect on the next request, audited", async () => {
    const { token } = await invite('lina@example.com', 'interviewer', { jobIds: [STAFF_BACKEND, PM_PAYMENTS] });
    await workspaces.acceptInvitation({ userId: LINA, email: 'lina@example.com' }, token);
    expect(await openJob(LINA, STAFF_BACKEND, dune.id)).toBe('allowed');
    await asOmar((ctx) => workspaces.changeJobAccess(ctx, LINA, { jobIds: [PM_PAYMENTS], clientIds: [] }));
    expect(await openJob(LINA, STAFF_BACKEND, dune.id)).toBe('403');
    expect(await openJob(LINA, PM_PAYMENTS, falcon.id)).toBe('allowed');
    expect(await audit.listFor(gulf, { type: 'member', id: LINA })).toContainEqual(
      expect.objectContaining({
        action: 'job_access.revoked',
        before: expect.objectContaining({ jobId: STAFF_BACKEND }),
      }),
    );
  });

  describe('Scenario Outline: Expired, revoked and used invitations do nothing', () => {
    // SAFETY: mutation check: made invitationState ignore expiresAt -> the expired row failed (Huda joined)
    // SAFETY: mutation check: made invitationState ignore revokedAt -> the revoked row failed (Huda joined)
    it.each(['expired', 'revoked', 'accepted'])('%s', async (state) => {
      const { token, invitation } = await invite('huda@example.com', 'recruiter');
      if (state === 'expired')
        await withWorkspace(app, gulf, (tx) =>
          tx.execute(
            sql`update workspaces.invitation set expires_at = now() - interval '1 second' where id = ${invitation.id}`,
          ),
        );
      if (state === 'revoked') await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
      if (state === 'accepted') {
        await tryAccept(token);
        await asOmar((ctx) => workspaces.removeMember(ctx, HUDA));
      }
      expect((await workspaces.findInvitation(token))?.state).toBe(state);
      await expect(tryAccept(token)).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      expect(await workspaces.getMembership(HUDA, gulf)).toBeNull();
    });

    it('a link that matches no invitation is invalid', async () => {
      expect(await workspaces.findInvitation(`${gulf}.not-a-token`)).toBeNull();
      expect(await workspaces.findInvitation('not-a-token')).toBeNull();
      await expect(tryAccept(`${gulf}.not-a-token`)).rejects.toThrow(new WorkspaceError('invitation_invalid'));
    });
  });

  // SAFETY: mutation check: removed authorize from inviteMember -> this test failed (the invitation was created)
  it('Scenario: Only an admin can invite: a recruiter gets 403 and no invitation is created', async () => {
    const count = (await listed()).length;
    await expect(
      as(RANA, gulf, (ctx) =>
        workspaces.inviteMember(ctx, {
          email: 'huda@example.com',
          role: 'recruiter',
          title: null,
          jobIds: [],
          clientIds: [],
        }),
      ),
    ).rejects.toThrow(ForbiddenError);
    expect(await listed()).toHaveLength(count);
  });

  // SAFETY: mutation check: removed assertCanChangeRole from removeMember -> this test failed (the last admin was removed)
  it('Scenario: The last admin cannot be removed', async () => {
    await expect(asOmar((ctx) => workspaces.removeMember(ctx, OMAR))).rejects.toThrow(new WorkspaceError('last_admin'));
    expect(await workspaces.getMembership(OMAR, gulf)).toMatchObject({ role: 'admin' });
  });

  it('removing a member ends their access and their grants, audited', async () => {
    await asOmar((ctx) => workspaces.removeMember(ctx, LINA));
    expect(await workspaces.getMembership(LINA, gulf)).toBeNull();
    expect((await asOmar((ctx) => workspaces.listJobGrants(ctx))).some((g) => g.userId === LINA)).toBe(false);
    expect(await audit.listFor(gulf, { type: 'member', id: LINA })).toContainEqual(
      expect.objectContaining({ action: 'member.removed' }),
    );
  });

  describe('Scenario: Invitations never cross workspaces', () => {
    let w1: string;

    beforeAll(async () => {
      w1 = (await newWorkspace('W1 invitations')).id;
      const w2 = (await newWorkspace('W2 invitations')).id;
      await as(ALEX, w2, (ctx) =>
        workspaces.inviteMember(ctx, {
          email: 'huda@example.com',
          role: 'recruiter',
          title: null,
          jobIds: [],
          clientIds: [],
        }),
      );
    });

    // SAFETY: mutation check: NO FORCE + DISABLE ROW LEVEL SECURITY on workspaces.invitation -> this test failed (saw the W2 invitation)
    // SAFETY: mutation check: replaced policy invitation_tenant_isolation with USING (true) -> this test failed (saw the W2 invitation)
    it('a W1 query with no WHERE clause returns no W2 invitation', async () => {
      const rows = await withWorkspace(app, w1, (tx) =>
        tx.execute<{ workspace_id: string }>(sql`select workspace_id from workspaces.invitation`),
      );
      expect(rows.filter((r) => r.workspace_id !== w1)).toEqual([]);
      expect(await as(ALEX, w1, (ctx) => workspaces.listInvitations(ctx))).toEqual([]);
    });
  });

  describe('AIV-P1-205: an invitation link the admin sends themselves', () => {
    const HASSAN = user(1045);
    const OTHER_ADMIN = user(1046);
    const accept = (token: string) =>
      workspaces.acceptInvitation({ userId: HASSAN, email: 'hassan@example.com' }, token);

    it('with no email alongside the invitation is stored as a link, queues nothing, and audits its channel', async () => {
      const { invitation } = await linkInvite();
      expect(invitation.channel).toBe('link');
      const queued = await withWorkspace(app, gulf, (tx) =>
        tx.execute(sql`select 1 from notifications.message where caused_by = ${invitation.id}`),
      );
      expect(queued).toHaveLength(0);
      expect(await audit.listFor(gulf, { type: 'invitation', id: invitation.id })).toEqual([
        expect.objectContaining({
          action: 'member.invited',
          actor: { type: 'user', id: OMAR },
          after: expect.objectContaining({ role: 'hiring_owner', channel: 'link' }),
        }),
      ]);
      const emailed = await asOmar((ctx) =>
        workspaces.inviteMember(
          ctx,
          { email: 'hassan@example.com', role: 'recruiter', title: null, jobIds: [], clientIds: [] },
          async () => {},
        ),
      );
      expect(emailed.invitation.channel).toBe('email');
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, emailed.invitation.id));
    });

    // SAFETY: mutation check: set only expiresAt (not tokenHash) in replaceInvitationToken -> this test failed (the old link still opened)
    it('Scenario: A lost link is replaced and the old one stops working', async () => {
      const { invitation, token: old } = await linkInvite();
      const first = await asOmar((ctx) => workspaces.reissueInvitationLink(ctx, invitation.id));
      const second = await asOmar((ctx) => workspaces.reissueInvitationLink(ctx, invitation.id));
      expect(first.invitation.channel).toBe('link');
      // A double reissue leaves exactly one working link: the last one.
      for (const stale of [old, first.token]) {
        expect((await workspaces.findInvitation(stale))?.state).toBeUndefined();
        await expect(accept(stale)).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      }
      expect(await audit.listFor(gulf, { type: 'invitation', id: invitation.id })).toContainEqual(
        expect.objectContaining({ action: 'invitation.link_reissued', actor: { type: 'user', id: OMAR } }),
      );
      await accept(second.token);
      expect(await workspaces.getMembership(HASSAN, gulf)).toMatchObject({ role: 'hiring_owner', status: 'active' });
      expect(await openJob(HASSAN, STAFF_BACKEND, dune.id)).toBe('allowed');
      expect(await openJob(HASSAN, PM_PAYMENTS, falcon.id)).toBe('403');
      // Single use: the link is spent, and an accepted invitation takes no new link.
      await expect(accept(second.token)).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      await expect(asOmar((ctx) => workspaces.reissueInvitationLink(ctx, invitation.id))).rejects.toThrow(
        new WorkspaceError('invitation_invalid'),
      );
      await asOmar((ctx) => workspaces.removeMember(ctx, HASSAN));
    });

    // SAFETY: mutation check: removed authorize from reissueInvitationLink -> every row failed (the link was replaced)
    describe('Scenario Outline: Only an admin creates or replaces a link', () => {
      const [OWNER, PANEL] = [user(1047), user(1048)];
      beforeAll(async () => {
        await addMember(gulf, OWNER, 'hiring_owner');
        await addMember(gulf, PANEL, 'interviewer');
      });

      it.each([
        ['a recruiter (not admin)', () => RANA],
        ['a hiring owner', () => OWNER],
        ['an interviewer', () => PANEL],
      ])('%s gets 403 and no invitation or token changes', async (_who, who) => {
        const { invitation, token } = await linkInvite();
        const count = (await listed()).length;
        await expect(
          as(who(), gulf, (ctx) =>
            workspaces.inviteMember(ctx, {
              email: 'huda@example.com',
              role: 'recruiter',
              title: null,
              jobIds: [],
              clientIds: [],
            }),
          ),
        ).rejects.toThrow(ForbiddenError);
        await expect(as(who(), gulf, (ctx) => workspaces.reissueInvitationLink(ctx, invitation.id))).rejects.toThrow(
          ForbiddenError,
        );
        expect(await listed()).toHaveLength(count);
        expect((await workspaces.findInvitation(token))?.state).toBe('open');
        await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
      });
    });

    it('a new link for an emailed invitation marks it sent by link, with the restarted expiry audited', async () => {
      const { invitation } = await asOmar((ctx) =>
        workspaces.inviteMember(
          ctx,
          { email: 'hassan@example.com', role: 'recruiter', title: null, jobIds: [], clientIds: [] },
          async () => {},
        ),
      );
      const { invitation: reissued } = await asOmar((ctx) => workspaces.reissueInvitationLink(ctx, invitation.id));
      expect(reissued.channel).toBe('link');
      expect(await audit.listFor(gulf, { type: 'invitation', id: invitation.id })).toContainEqual(
        expect.objectContaining({
          action: 'invitation.link_reissued',
          after: { expiresAt: reissued.expiresAt.toISOString() },
        }),
      );
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
    });

    // The raw update has no repository filter: row-level security alone hides the row (ADR-005).
    it('Scenario: Another workspace cannot replace the link, with or without the repository filter', async () => {
      const { invitation, token } = await linkInvite();
      const other = (await newWorkspace('Rival invitations', OTHER_ADMIN)).id;
      await expect(
        as(OTHER_ADMIN, other, (ctx) => workspaces.reissueInvitationLink(ctx, invitation.id)),
      ).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      const changed = await withWorkspace(app, other, (tx) =>
        tx.execute(sql`update workspaces.invitation set token_hash = 'x' where id = ${invitation.id} returning id`),
      );
      expect(changed).toHaveLength(0);
      expect((await workspaces.findInvitation(token))?.state).toBe('open');
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
    });

    // SAFETY: mutation check: dropped the email match in acceptInvitation -> this test failed (Rami joined)
    it('Scenario: Another email cannot use the link', async () => {
      const { invitation, token } = await linkInvite();
      await expect(workspaces.acceptInvitation({ userId: HUDA, email: 'rami@example.com' }, token)).rejects.toThrow(
        new WorkspaceError('invitation_email'),
      );
      expect(await workspaces.getMembership(HUDA, gulf)).toBeNull();
      await asOmar((ctx) => workspaces.revokeInvitation(ctx, invitation.id));
    });

    it('the channel check constraint refuses anything but email or link', async () => {
      await expect(
        withWorkspace(app, gulf, (tx) =>
          tx.execute(sql`update workspaces.invitation set channel = 'sms' where workspace_id = ${gulf}`),
        ),
      ).rejects.toThrow(expect.objectContaining({ code: '23514', constraint: 'invitation_channel_check' }));
    });
  });
});

describe('AIV-P1-280: invite a hiring owner from the job, granted that job only', () => {
  const ADMIN = user(1281);
  const AYESHA = user(1282); // recruiter
  const RAMI = user(1283); // interviewer granted QA
  const HUDA = user(1284);
  const [QA, OTHER] = [job(1281), job(1282)] as [string, string];
  const huda = { jobId: QA, email: 'huda@example.com', name: 'Huda Client', reason: 'She signs off the QA hire' };
  let recruitSuper: string;
  const listed = () => as(ADMIN, recruitSuper, (ctx) => workspaces.listInvitations(ctx));
  const openJob = (userId: string, jobId: string) =>
    as(userId, recruitSuper, (ctx) => workspaces.authorize(ctx, 'job.view', { jobId })).then(
      () => 'allowed',
      (error: unknown) => (error instanceof ForbiddenError ? '403' : `threw ${String(error)}`),
    );

  beforeAll(async () => {
    recruitSuper = (await newWorkspace('RECRUIT-SUPER', ADMIN)).id;
    await addMember(recruitSuper, AYESHA, 'recruiter');
    await addMember(recruitSuper, RAMI, 'interviewer');
    await as(ADMIN, recruitSuper, (ctx) => workspaces.grantJobAccess(ctx, { userId: RAMI, jobId: QA }));
  });

  it('Scenario: Invite from the job: a hiring-owner invitation granting this job only, audited with the reason', async () => {
    const { invitation } = await as(AYESHA, recruitSuper, (ctx) => workspaces.inviteHiringOwner(ctx, huda));
    expect(invitation).toMatchObject({
      name: 'Huda Client',
      email: 'huda@example.com',
      role: 'hiring_owner',
      jobIds: [QA],
      clientIds: [],
      channel: 'link',
    });
    expect(await as(AYESHA, recruitSuper, (ctx) => workspaces.listJobInvitations(ctx, QA))).toEqual([invitation]);
    expect(await as(AYESHA, recruitSuper, (ctx) => workspaces.listJobInvitations(ctx, OTHER))).toEqual([]);
    const [entry] = await audit.listFor(recruitSuper, { type: 'invitation', id: invitation.id });
    expect(entry).toMatchObject({
      action: 'member.invited',
      actor: { type: 'user', id: AYESHA },
      note: 'She signs off the QA hire',
      after: { role: 'hiring_owner', jobId: QA, jobs: 1, clients: 0 },
    });
    expect(entry?.occurredAt).toBeInstanceOf(Date);
    expect(JSON.stringify(entry)).not.toMatch(/huda|Huda Client/i);
    await as(ADMIN, recruitSuper, (ctx) => workspaces.revokeInvitation(ctx, invitation.id));
  });

  // SAFETY: mutation check: removed authorize from inviteHiringOwner -> this test failed (the invitation was created)
  // SAFETY: mutation check: added interviewer to job.invite_owner -> this test failed (Rami's invitation was created)
  it('Scenario: Only a recruiter or admin can invite: an interviewer granted this job is refused and nothing is created', async () => {
    const count = (await listed()).length;
    await expect(as(RAMI, recruitSuper, (ctx) => workspaces.inviteHiringOwner(ctx, huda))).rejects.toThrow(
      ForbiddenError,
    );
    expect(await listed()).toHaveLength(count);
  });

  // SAFETY: mutation check: made inviteHiringOwner invite a recruiter with no jobs -> this test failed (Huda joined as a recruiter, who opens every job)
  it('Scenario: The new hiring owner reaches only this job', async () => {
    const { token } = await as(AYESHA, recruitSuper, (ctx) => workspaces.inviteHiringOwner(ctx, huda));
    await workspaces.acceptInvitation({ userId: HUDA, email: 'huda@example.com' }, token);
    expect(await workspaces.getMembership(HUDA, recruitSuper)).toMatchObject({ role: 'hiring_owner' });
    expect(await openJob(HUDA, QA)).toBe('allowed');
    expect(await openJob(HUDA, OTHER)).toBe('403');
    expect(await as(AYESHA, recruitSuper, (ctx) => workspaces.listJobInvitations(ctx, QA))).toEqual([]);
  });

  describe('Copy the link again', () => {
    // SAFETY: mutation check: skipped the invitesOwnerOf check in reissueInvitationLink -> this test failed (the admin's invitation got a new link)
    it("a recruiter makes a new link for this job's invitation only; the old one stops working", async () => {
      const mine = await as(AYESHA, recruitSuper, (ctx) =>
        workspaces.inviteHiringOwner(ctx, { ...huda, email: 'huda.second@example.com' }),
      );
      const fresh = await as(AYESHA, recruitSuper, (ctx) =>
        workspaces.reissueInvitationLink(ctx, mine.invitation.id, QA),
      );
      expect(await workspaces.findInvitation(mine.token)).toBeNull();
      expect((await workspaces.findInvitation(fresh.token))?.state).toBe('open');
      // The invitation is for QA, not OTHER; and a wider invitation stays the admin's.
      await expect(
        as(AYESHA, recruitSuper, (ctx) => workspaces.reissueInvitationLink(ctx, mine.invitation.id, OTHER)),
      ).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      const wide = await as(ADMIN, recruitSuper, (ctx) =>
        workspaces.inviteMember(ctx, {
          email: 'faisal@example.com',
          role: 'hiring_owner',
          title: null,
          jobIds: [QA, OTHER],
          clientIds: [],
        }),
      );
      await expect(
        as(AYESHA, recruitSuper, (ctx) => workspaces.reissueInvitationLink(ctx, wide.invitation.id, QA)),
      ).rejects.toThrow(new WorkspaceError('invitation_invalid'));
      expect((await workspaces.findInvitation(wide.token))?.state).toBe('open');
      await expect(
        as(AYESHA, recruitSuper, (ctx) => workspaces.reissueInvitationLink(ctx, wide.invitation.id)),
      ).rejects.toThrow(ForbiddenError);
    });

    it('an interviewer cannot', async () => {
      const { invitation } = await as(AYESHA, recruitSuper, (ctx) =>
        workspaces.inviteHiringOwner(ctx, { ...huda, email: 'huda.third@example.com' }),
      );
      await expect(
        as(RAMI, recruitSuper, (ctx) => workspaces.reissueInvitationLink(ctx, invitation.id, QA)),
      ).rejects.toThrow(ForbiddenError);
      await expect(as(RAMI, recruitSuper, (ctx) => workspaces.listJobInvitations(ctx, QA))).rejects.toThrow(
        ForbiddenError,
      );
    });
  });
});
