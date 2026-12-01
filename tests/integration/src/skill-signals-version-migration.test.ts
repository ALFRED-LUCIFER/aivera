import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { createDb, type Db } from '@credalent/db';
import { sql } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// AIV-P1-182: migration 0039 adds the classifier version to repository reads already stored. A read is stored on the
// migrations before it, then 0039 runs on it: it reads as version 1, so the re-read job finds it. Synthetic ids only.
const rolesSql = readFileSync(createRequire(import.meta.url).resolve('@credalent/db/sql/roles.sql'), 'utf8');
const migrations = join(
  import.meta.dirname,
  '..',
  '..',
  '..',
  'modules',
  'evidence',
  'src',
  'infrastructure',
  'migrations',
);
const W = '0190d4a2-0000-7000-8000-00000000aa01';
const SOURCE = '0190d4a2-0000-7000-8000-00000000bb01';
const CANDIDATE = '0190d4a2-0000-7000-8000-00000000cc01';

let container: StartedPostgreSqlContainer;
let migrator: Db;
let before: string;

/** As the migrator, in workspace W: FORCE ROW LEVEL SECURITY applies to the table owner too. */
const scoped = <T>(work: (tx: Parameters<Parameters<Db['transaction']>[0]>[0]) => Promise<T>) =>
  migrator.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.workspace_id', ${W}, true)`);
    return work(tx);
  });

const run = (folder: string) =>
  migrate(migrator, { migrationsFolder: folder, migrationsSchema: 'migrations', migrationsTable: 'evidence' });

beforeAll(async () => {
  container = await new PostgreSqlContainer('pgvector/pgvector:pg17').withDatabase('aivera').start();
  const admin = createDb(container.getConnectionUri(), { max: 1 });
  await admin.$client.unsafe(rolesSql);
  await admin.$client.end();
  migrator = createDb(
    `postgres://aivera_migrator:local_dev_only@${container.getHost()}:${container.getPort()}/${container.getDatabase()}`,
    { max: 1 },
  );
  // The evidence migrations as they were before the classifier version: 0000 to 0038.
  before = mkdtempSync(join(tmpdir(), 'evidence-0038-'));
  cpSync(migrations, before, { recursive: true });
  const journal = JSON.parse(readFileSync(join(before, 'meta', '_journal.json'), 'utf8')) as {
    entries: { idx: number }[];
  };
  journal.entries = journal.entries.filter((e) => e.idx <= 38);
  writeFileSync(join(before, 'meta', '_journal.json'), JSON.stringify(journal));
});

afterAll(async () => {
  await migrator?.$client.end();
  if (before) rmSync(before, { recursive: true, force: true });
  await container?.stop();
});

describe('Migration 0039 (AIV-P1-182)', () => {
  it('applies forward on a database holding an earlier read, which reads as classifier version 1', async () => {
    await run(before);
    await scoped(async (tx) => {
      await tx.execute(sql`insert into evidence.source (workspace_id, id, candidate_id, kind, label, url, captured_at,
        synthetic, created_at) values (${W}, ${SOURCE}, ${CANDIDATE}, 'repository', 'checkout-e2e',
        'https://github.com/hessa-credalent-example/checkout-e2e', now(), true, now())`);
      await tx.execute(sql`insert into evidence.repository_read (workspace_id, source_id, candidate_id, url, emails,
        status, files_inspected) values (${W}, ${SOURCE}, ${CANDIDATE},
        'https://github.com/hessa-credalent-example/checkout-e2e', '{}', 'pending', null)`);
    });
    await run(migrations);
    const rows = await scoped((tx) =>
      tx.execute<{ v: number }>(sql`select skill_signals_version as v from evidence.repository_read`),
    );
    expect([...rows]).toEqual([{ v: 1 }]);
  });
});
