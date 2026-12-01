// The one-off re-read after a skill classifier change (AIV-P1-182): `pnpm --filter worker reread`, run by the owner
// once after a deploy that raises SKILL_SIGNALS_VERSION (in Azure, as a worker-image job: docs/runbooks/pilot-environment.md).
// Connects as DATABASE_URL (the app role, under row-level security); the worker sends what it queues as usual.
import { createDb } from '@credalent/db';
import { createRepositoryRereadJob } from '@credalent/evidence/composition';
import { createApplicationReads } from '@credalent/intake/composition';
import { log } from '@credalent/observability';
import { createWorkspaceDirectory } from '@credalent/workspaces/composition';
import { z } from 'zod';
import { systemConsumer } from './serviceBus.ts';

const env = z.object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }) }).parse(process.env);
const db = createDb(env.DATABASE_URL, { max: 1 });
const directory = createWorkspaceDirectory(db);

const reread = systemConsumer(
  'every workspace in its own transaction; each refresh request carries its workspace id and runs under its RLS',
  createRepositoryRereadJob({
    db,
    // Active workspaces only: a pending one has no reads, and a suspended one takes no new work; its reads still go
    // stale by version, so its first refresh after reactivation re-reads them.
    workspaceIds: async () => (await directory.listStatuses()).filter((w) => w.status === 'active').map((w) => w.id),
    jobsForCandidate: createApplicationReads().jobsForCandidate,
  }),
);

try {
  // Counts only, never a candidate, login or repository (AGENTS.md 1.2).
  const { workspaces, requested } = await reread();
  log.info({ workspaces, requested }, 'repository re-reads queued');
} catch (error) {
  log.error({ 'error.type': error instanceof Error ? error.name : 'unknown' }, 'repository re-read job failed');
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
