// The one-off re-assessments, each run by the owner once after its deploy (in Azure, as a worker-image job, like
// `reread`: docs/runbooks/pilot-environment.md); a rerun finds none left and writes nothing:
// - `pnpm --filter worker backfill-verified` (AIV-P1-263): each candidate whose latest result predates verified levels;
// - `pnpm --filter worker rescore-capped` (AIV-P1-271): each candidate whose latest result was scored before the cap at
//   the level the job needs, so no ranking mixes the two formulas.
// Connects as DATABASE_URL (the app role, under row-level security). With a model configured, each new result's first
// pass gets its "What it rests on" line, as on the worker; without one it is stored without it.
import { createAiClient, providerFromEnv } from '@credalent/ai';
import { createCappedRescoreJob, createVerifiedBackfillJob } from '@credalent/assessment/composition';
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

// Read before the pool opens, so a wrong argument stops with nothing to close.
const JOBS = { 'backfill-verified': createVerifiedBackfillJob, 'rescore-capped': createCappedRescoreJob };
const name = z.enum(['backfill-verified', 'rescore-capped']).parse(process.argv[2]);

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

const reassess = systemConsumer(
  'every workspace, one job per transaction; each runs under its workspace id and RLS',
  JOBS[name]({
    db,
    // Active workspaces only, as `reread`: a suspended one catches up at its next re-assessment.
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
  // Counts only, never a candidate or a score (AGENTS.md 1.2).
  const { workspaces, jobsChecked } = await reassess();
  log.info({ job: name, workspaces, jobsChecked }, 'one-off re-assessment done');
} catch (error) {
  log.error(
    { job: name, 'error.type': error instanceof Error ? error.name : 'unknown' },
    'one-off re-assessment failed',
  );
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
