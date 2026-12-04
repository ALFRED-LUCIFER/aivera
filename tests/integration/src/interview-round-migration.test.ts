import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Db } from '@credalent/db';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P2-095: migration 0007 turns the three fixed rounds of interviews already stored into numbers on the job's plan,
// by a type rewrite (no UPDATE, so row-level security is never lifted). Rows are stored on the migrations before it,
// then 0007 and 0008 run on them. Synthetic ids only.
const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const migrations = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'modules',
  'interviews',
  'src',
  'infrastructure',
  'migrations',
);
const W = '0190d4a2-0000-7000-8000-00000000aa01';

let container: StartedPostgreSqlContainer;
let migrator: Db;
let before: string;

const run = (folder: string) =>
  migrate(migrator, { migrationsFolder: folder, migrationsSchema: 'migrations', migrationsTable: 'interviews' });

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  const admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  await admin.$client.end();
  migrator = createDb(
    `postgres://aivera_migrator:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`,
    { max: 1 },
  );
  // The interviews migrations as they were before round plans: 0000 to 0006.
  before = mkdtempSync(join(tmpdir(), 'interviews-0006-'));
  cpSync(migrations, before, { recursive: true });
  const journal = JSON.parse(readFileSync(join(before, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number }[];
  };
  journal.entries = journal.entries.filter((e) => e.idx <= 6);
  writeFileSync(join(before, 'meta', '_journal.json'), JSON.stringify(journal));
});

afterAll(async () => {
  await migrator?.$client.end();
  if (before) rmSync(before, { recursive: true, force: true });
  await container?.stop();
});

describe('Migration 0007 (AIV-P2-095)', () => {
  // SAFETY: mutation check: swapped 2 and 3 in 0007's USING mapping -> this test failed (Round 2 read 3)
  it('turns Round 1, 2 and 3 of stored interviews into 1, 2 and 3, with no name or format', async () => {
    await run(before);
    await migrator.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${W}, true)`);
      for (const [n, round] of ['structured_screen', 'evidence_defence', 'panel'].entries())
        await tx.execute(sql`insert into interviews.interview (id, workspace_id, application_id, job_id, candidate_id,
          round, interviewer_user_id, status, rubric_version_id, competency_ids, created_by, created_at)
          values (${`0190d4a2-0000-7000-8000-00000000bb0${n}`}, ${W}, gen_random_uuid(), gen_random_uuid(),
          gen_random_uuid(), ${round}, ${W}, 'to_schedule', gen_random_uuid(), '{}', ${W}, now())`);
    });
    await run(migrations);
    const rows = await migrator.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.workspace_id', ${W}, true)`);
      return tx.execute<{ round: number; round_name: string | null; round_format: string | null }>(
        sql`select round, round_name, round_format from interviews.interview order by id`,
      );
    });
    expect([...rows]).toEqual([
      { round: 1, round_name: null, round_format: null },
      { round: 2, round_name: null, round_format: null },
      { round: 3, round_name: null, round_format: null },
    ]);
  });
});
