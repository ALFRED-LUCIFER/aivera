import { readFileSync } from 'node:fs';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, migrateModules, MODULES, withWorkspace, type Db } from '@credalent/db';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-121 (ADR-017 point 5): dev and test share one PostgreSQL server. infra/sql/bootstrap-roles.sql, run here as
// on Azure, makes aivera_app, aivera_migrator, aivera_relay and aivera_public NOLOGIN group roles and gives each environment its own logins, which may connect to their
// own database only and run as the group role through `?role=` in their URL. Azure's
// pgaadauth_create_principal_with_oid is stood in for by a function that creates a password login.

const bootstrap = readFileSync(new URL('../../../infra/sql/bootstrap-roles.sql', import.meta.url), 'utf8');
const W1 = '0190d4a2-0000-7000-8000-000000000001';
const W2 = '0190d4a2-0000-7000-8000-000000000002';

let container: StartedPostgreSqlContainer;
type Raw = Db['$client'];
let admin: Raw;
const opened: { end: () => Promise<unknown> }[] = [];

const url = (login: string, db: string, role?: string) =>
  `postgres://${login}:p@${container.getHost()}:${container.getPort()}/${db}${role ? `?role=${role}` : ''}`;

// packages/db's raw client: the URL's `role` reaches the server through it, as in the apps.
function client(login: string, db: string, role?: string): Raw {
  const c = createDb(url(login, db, role), { max: 1 }).$client;
  opened.push(c);
  return c;
}

/** Runs the real bootstrap file with psql inside the container, as bootstrap-db.sh does on Azure. */
async function runBootstrap(env: string) {
  const result = await container.exec([
    'psql',
    '-U',
    container.getUsername(),
    '-d',
    'postgres',
    '-v',
    'ON_ERROR_STOP=1',
    '-v',
    `db=credalent_${env}`,
    '-v',
    `app_oid=${env}-app`,
    '-v',
    `cicd_oid=${env}-cicd`,
    '-v',
    `relay_oid=${env}-relay`,
    '-v',
    'app_limit=20',
    '-f',
    '/tmp/bootstrap-roles.sql',
  ]);
  return result;
}

const errorCode = (run: Promise<unknown>) =>
  run.then(
    () => 'connected',
    (e: { code?: string }) => e.code,
  );

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('postgres').start();
  admin = createDb(container.getConnectionUri(), { max: 1 }).$client;
  await admin.unsafe(`
    CREATE FUNCTION pgaadauth_create_principal_with_oid(n text, o text, t text, a boolean, m boolean) RETURNS text
    LANGUAGE plpgsql AS $$ BEGIN EXECUTE format('CREATE ROLE %I LOGIN PASSWORD %L', n, 'p'); RETURN n; END $$`);
  await admin.unsafe('CREATE DATABASE credalent_dev');
  await admin.unsafe('CREATE DATABASE credalent_test');
  await container.copyContentToContainer([{ content: bootstrap, target: '/tmp/bootstrap-roles.sql' }]);
  for (const env of ['dev', 'test']) {
    const r = await runBootstrap(env);
    if (r.exitCode !== 0) console.log(r.output);
    expect(r.exitCode).toBe(0);
  }
}, 120_000);

afterAll(async () => {
  await Promise.all(opened.map((c) => c.end()));
  await admin?.end();
  await container?.stop();
});

describe('Scenario: A login role reaches its own database only', () => {
  it("dev's app login runs as aivera_app in credalent_dev", async () => {
    const [who] = await client('credalent_dev_app', 'credalent_dev', 'aivera_app')`select current_user, session_user`;
    expect(who).toEqual({ current_user: 'aivera_app', session_user: 'credalent_dev_app' });
  });

  it.each([
    ['credalent_dev_app', 'credalent_test'],
    ['credalent_dev_migrator', 'credalent_test'],
    ['credalent_test_relay', 'credalent_dev'],
  ])('%s is refused by %s', async (login, db) => {
    expect(await errorCode(client(login, db)`select 1`)).toBe('42501');
  });

  // SAFETY: mutation check: made the bootstrap's group grants WITH INHERIT TRUE -> this test failed (dev's app login
  // reached credalent_test through the stray grant)
  it('a stray CONNECT grant to a group role still lets no login into the other database', async () => {
    await admin.unsafe('GRANT CONNECT ON DATABASE credalent_test TO aivera_app');
    try {
      expect(await errorCode(client('credalent_dev_app', 'credalent_test', 'aivera_app')`select 1`)).toBe('42501');
    } finally {
      await admin.unsafe('REVOKE CONNECT ON DATABASE credalent_test FROM aivera_app');
    }
  });

  it('aivera_app still enters aivera_public with SET LOCAL ROLE', async () => {
    const app = client('credalent_dev_app', 'credalent_dev', 'aivera_app');
    const [row] = await app.begin(async (tx) => {
      await tx`set local role aivera_public`;
      return tx`select current_user`;
    });
    expect(row).toEqual({ current_user: 'aivera_public' });
  });
});

describe('Scenario: The bootstrap stops when isolation breaks', () => {
  // SAFETY: mutation check: removed the isolation check's RAISE from bootstrap-roles.sql -> this test failed
  it("fails when a login can connect to another environment's database", async () => {
    await admin.unsafe('GRANT CONNECT ON DATABASE credalent_test TO credalent_dev_app');
    try {
      const result = await runBootstrap('test');
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain('isolation check failed: credalent_dev_app can connect to credalent_test');
    } finally {
      await admin.unsafe('REVOKE CONNECT ON DATABASE credalent_test FROM credalent_dev_app');
    }
  });

  it('is safe to rerun and sets each login a connection limit', async () => {
    expect((await runBootstrap('dev')).exitCode).toBe(0);
    const limits =
      await admin`select rolname, rolconnlimit from pg_roles where rolname like 'credalent\\_dev\\_%' order by 1`;
    expect(limits).toEqual([
      { rolname: 'credalent_dev_app', rolconnlimit: 20 },
      { rolname: 'credalent_dev_migrator', rolconnlimit: 2 },
      { rolname: 'credalent_dev_relay', rolconnlimit: 2 },
    ]);
  });

  // Scenario: Connection limits stop one environment starving the other. No other test holds a credalent_test_app connection open.
  // SAFETY: mutation check: removed the CONNECTION LIMIT statement from bootstrap-roles.sql -> this test failed
  it("test's app login is refused past its limit while dev's app login still connects", async () => {
    const full = Array.from(
      { length: 20 },
      () => createDb(url('credalent_test_app', 'credalent_test'), { max: 1 }).$client,
    );
    try {
      await Promise.all(full.map((c) => c`select 1`));
      const extra = createDb(url('credalent_test_app', 'credalent_test'), { max: 1 }).$client;
      opened.push(extra);
      expect(await errorCode(extra`select 1`)).toBe('53300'); // too many connections for role
      expect(await errorCode(client('credalent_dev_app', 'credalent_dev')`select 1`)).toBe('connected');
    } finally {
      await Promise.all(full.map((c) => c.end()));
    }
  });
});

describe("Scenario: Dev's migration leaves the test database unchanged, and RLS holds through the group role", () => {
  let app: Db;

  beforeAll(async () => {
    await migrateModules(url('credalent_dev_migrator', 'credalent_dev', 'aivera_migrator'), MODULES);
    // packages/db's own client, so a change that drops the URL's `role` parameter fails here.
    app = createDb(url('credalent_dev_app', 'credalent_dev', 'aivera_app'), { max: 1 });
    opened.push(app.$client);
  }, 180_000);

  it('the schemas are owned by aivera_migrator in credalent_dev, and credalent_test has none', async () => {
    const owners = await client('credalent_dev_migrator', 'credalent_dev')`
      select distinct pg_get_userbyid(nspowner) as owner from pg_namespace where nspname = 'audit'`;
    expect(owners).toEqual([{ owner: 'aivera_migrator' }]);
    const testSchemas = await client('credalent_test_migrator', 'credalent_test')`
      select count(*)::int as n from pg_namespace where nspname = 'audit'`;
    expect(testSchemas).toEqual([{ n: 0 }]);
  });

  it("the app runs as aivera_app and reads only its workspace's rows", async () => {
    const [who] = await app.execute<{ current_user: string }>(sql`select current_user`);
    expect(who?.current_user).toBe('aivera_app');
    await withWorkspace(app, W1, (tx) =>
      tx.execute(sql`insert into audit.entry (id, workspace_id, occurred_at, actor_type, action, subject_type, subject_id)
        values ('0190d4a2-0000-7000-8000-000000000301', ${W1}, now(), 'system', 'rubric.approved', 'candidate', ${W2})`),
    );
    const other = await withWorkspace(app, W2, (tx) => tx.execute(sql`select count(*)::int as n from audit.entry`));
    expect(other[0]).toEqual({ n: 0 });
  });
});
