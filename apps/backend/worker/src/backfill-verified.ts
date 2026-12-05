// The one-off verified-share backfill (AIV-P1-263): `pnpm --filter worker backfill-verified`, run by the owner once
// after the deploy that adds verified levels (in Azure, as a worker-image job, like `reread`: docs/runbooks/pilot-environment.md).
// Re-assesses each candidate whose latest result predates verified levels; a rerun finds none and writes nothing.
// Connects as DATABASE_URL (the app role, under row-level security). With a model configured, each new result's first
// pass gets its "What it rests on" line, as on the worker; without one it is stored without it.
import { createAiClient, providerFromEnv } from '@credalent/ai';
import { createVerifiedBackfillJob } from '@credalent/assessment/composition';
import { createAudit } from '@credalent/audit/composition';
import { createDb } from '@credalent/db';
import { readEvidenceForJobAsSystem } from '@credalent/evidence/composition';
import { createApplicationReads } from '@credalent/intake/composition';
import { createApprovedRubricReads } from '@credalent/jobs/composition';
import { log } from '@credalent/observability';
import { createAiTokenBudget, createWorkspaceDirectory } from '@credalent/workspaces/composition';
import { z } from 'zod';
import { credentialFor } from './credentials.ts';
import { identifiersOf } from './identifiers.ts';
import { systemConsumer } from './serviceBus.ts';

const env = z
  .object({
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    AZURE_CLIENT_ID: z.string().optional(),
    AZURE_OPENAI_RESOURCE_NAME: z.string().optional(),
    AI_PROVIDER: z.string().optional(),
  })
  .parse(process.env);
const db = createDb(env.DATABASE_URL, { max: 1 });
const now = () => new Date();
const model = env.AZURE_OPENAI_RESOURCE_NAME !== undefined || env.AI_PROVIDER === 'fake';

const backfill = systemConsumer(
  'every workspace, one job per transaction; each runs under its workspace id and RLS',
  createVerifiedBackfillJob({
    db,
    // Active workspaces only, as `reread`: a suspended one is backfilled by its next re-assessment.
    workspaceIds: async () =>
      (await createWorkspaceDirectory(db).listStatuses()).filter((w) => w.status === 'active').map((w) => w.id),
    audit: createAudit(db, now),
    ...createApprovedRubricReads(),
    evidenceForJob: readEvidenceForJobAsSystem,
    applications: createApplicationReads(),
    ai: model
      ? createAiClient({
          provider: providerFromEnv(process.env, credentialFor(env.AZURE_CLIENT_ID)),
          budget: createAiTokenBudget(db),
        })
      : undefined,
    identifiersOf,
    now,
  }),
);

try {
  // Counts only, never a candidate (AGENTS.md 1.2).
  const { workspaces, jobsChecked } = await backfill();
  log.info({ workspaces, jobsChecked }, 'verified-share backfill done');
} catch (error) {
  log.error({ 'error.type': error instanceof Error ? error.name : 'unknown' }, 'verified-share backfill failed');
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
