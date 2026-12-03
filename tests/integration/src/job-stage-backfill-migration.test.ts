import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Db } from '@credalent/db';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-018: jobs stored before 0025 have no stage_changed_at; 0026 must fill every one, in every workspace, run by the
// migrator under FORCE ROW LEVEL SECURITY, or 0027's SET NOT NULL fails the deploy (deploy-dev, 3 Dec 2026). Jobs are
// stored on the migrations up to 0025, then the full `db migrate` runs over them. Synthetic ids only.
const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const repoRoot = join(import.meta.dirname, '..', '..', '..');
const migrations = join(repoRoot, 'modules', 'jobs', 'src', 'infrastructure', 'migrations');
const dbCli = join(repoRoot, 'packages', 'db', 'src', 'cli.ts');
const WORKSPACES = ['0190d4a2-0000-7000-8000-00000000ab01', '0190d4a2-0000-7000-8000-00000000ab02'];

let container: StartedPostgreSqlContainer;
let migrator: Db;
let before: string;

const migratorUrl = () =>
  `postgres://aivera_migrator:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`;
const inWorkspace = <T>(w: string, fn: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<T>) =>
  migrator.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${w}, true), set_config('app.job_scope', 'all', true)`);
    return fn(tx);
  });

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  const admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  await admin.$client.end();
  migrator = createDb(migratorUrl(), { max: 1 });
  // The jobs migrations before the desk backfill: 0000 to 0025, so jobs are stored with no stage_changed_at before 0026 runs.
  before = mkdtempSync(join(tmpdir(), 'jobs-0025-'));
  cpSync(migrations, before, { recursive: true });
  const journal = JSON.parse(readFileSync(join(before, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number }[];
  };
  journal.entries = journal.entries.filter((e) => e.idx <= 25);
  writeFileSync(join(before, 'meta', '_journal.json'), JSON.stringify(journal));
});

afterAll(async () => {
  await migrator?.$client.end();
  if (before) rmSync(before, { recursive: true, force: true });
  await container?.stop();
});

describe('Migration 0026 (AIV-P2-018)', () => {
  // SAFETY: mutation check: 0026 back to `UPDATE "jobs"."job" SET "stage_changed_at" = now() WHERE "stage_changed_at" IS NULL;` -> this test failed (db migrate exited: 0027 SET NOT NULL, 23502)
  it('fills stage_changed_at for every stored job in every workspace, so the full migrate succeeds', async () => {
    await migrate(migrator, { migrationsFolder: before, migrationsSchema: 'migrations', migrationsTable: 'jobs' });
    for (const [i, w] of WORKSPACES.entries())
      await inWorkspace(w, (tx) =>
        tx.execute(sql`insert into jobs.job (id, workspace_id, title, job_type, description, stage, published,
          synthetic, created_by, created_at)
          values (${`0190d4a2-0000-7000-8000-00000000ac0${i}`}, ${w}, 'Synthetic job', 'software_engineering',
          'Synthetic demo job.', 'defining_rubric', false, true, ${w}, now() - interval '30 days')`),
      );

    execFileSync(process.execPath, [dbCli, 'migrate'], {
      env: { ...process.env, DATABASE_MIGRATOR_URL: migratorUrl() },
      stdio: 'pipe',
    });

    for (const w of WORKSPACES) {
      const rows = await inWorkspace(w, (tx) =>
        tx.execute<{ filled: boolean }>(
          sql`select stage_changed_at > now() - interval '1 day' as filled from jobs.job`,
        ),
      );
      expect([...rows]).toEqual([{ filled: true }]);
    }
  });
});
