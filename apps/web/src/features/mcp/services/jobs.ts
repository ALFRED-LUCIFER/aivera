import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError } from '@credalent/workspaces';
import { getAssessment } from '@/server/assessment';
import { getJobs } from '@/server/jobs';
import { mcpTool } from '@/server/mcp';
import { oauthServer } from '@/server/oauth';
import { clientName } from '@/server/workspace';
import {
  getJobInput,
  getJobOutput,
  getJobResult,
  listJobsInput,
  listJobsOutput,
  listJobsResult,
} from '../domain/tools';

// MCP tools (AIV-P1-229): every export here is one tool, declared with `mcpTool` (entry-point architecture test). No
// candidate data, so no audit entry (ADR-021 point 4).

// The endpoint answers 404 without a public origin (`mcpEndpoint`), so a tool always has one.
const origin = () => oauthServer()?.issuer ?? '';

/** The jobs the member may see, as the Jobs list shows them; hiring owners and interviewers get their granted jobs. */
export const listJobs = mcpTool(
  'job.list',
  async (ctx, { stage }) => {
    const jobs = (await getJobs().listJobsForDesk(ctx)).filter((job) => !stage || job.stage === stage);
    // jobs cannot import assessment, so the count is composed here, in the same transaction (AIV-P1-099).
    const assessed = await getAssessment().countAssessed(
      ctx,
      jobs.map((job) => job.id),
    );
    // shortcut: one client read per agency job (`clientName`); read the clients once if a workspace lists hundreds.
    const listed = await Promise.all(
      jobs.map(async (job) => ({
        ...job,
        client: await clientName(ctx, job.clientId),
        assessed: assessed[job.id] ?? 0,
      })),
    );
    return listJobsResult(await getTranslations(defaultLocale, defaultTimeZone), origin(), listed);
  },
  {
    name: 'list_jobs',
    input: listJobsInput,
    output: listJobsOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);

/** One job with its scoring guide's status and competencies; authorised on the stored job (`job.view`). */
export const getJob = mcpTool(
  'job.view',
  async (ctx, { jobId }) => {
    const job = await getJobs().getJob(ctx, jobId);
    const versions = await getJobs().listRubricVersions(ctx, jobId);
    if (!job || !versions) throw new ForbiddenError();
    return getJobResult(await getTranslations(defaultLocale, defaultTimeZone), origin(), job, versions);
  },
  {
    name: 'get_job',
    input: getJobInput,
    output: getJobOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
    // The stored job and its client, read in the member's scope: an ungranted job reads as none and is refused.
    resource: async (ctx, { jobId }) => {
      const job = await getJobs().getJob(ctx, jobId);
      if (!job) throw new ForbiddenError();
      return { jobId: job.id, clientId: job.clientId };
    },
  },
);
