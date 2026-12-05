import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { jobTypeLabel, offeredJobTypes, rebalanceWeights, type Job } from '@credalent/jobs';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { after } from 'next/server';
import { getAssessment } from '@/server/assessment';
import { getCatalogue, getCompetencyDrafting, getJobs } from '@/server/jobs';
import { McpRefusal, mcpOrigin as origin, mcpTool, mcpWriteTool } from '@/server/mcp';
import type { z } from 'zod';
import { getWorkspaces } from '@/server/workspace';
import {
  createJobDraftInput,
  createJobDraftOutput,
  createJobDraftResult,
  getJobInput,
  getJobOutput,
  getJobResult,
  listJobsInput,
  listJobsOutput,
  listJobsResult,
  listJobTypesInput,
  listJobTypesOutput,
  listJobTypesResult,
} from '../domain/tools';

// MCP tools (AIV-P1-229, AIV-P1-230): every export here is one tool, declared with `mcpTool` or `mcpWriteTool`
// (entry-point architecture test). No candidate data, so no `connector.tool_called` entry (ADR-021 point 4).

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
    // Only admins and recruiters may list clients (`client.manage`), as on the Jobs list: the others see no client
    // names. Archived clients too, so their jobs keep the name.
    const clients = ctx.role === 'admin' || ctx.role === 'recruiter' ? await getWorkspaces().listClients(ctx) : [];
    const clientName = new Map(clients.map((c) => [c.id, c.name]));
    const listed = jobs.map((job) => ({
      ...job,
      client: clientName.get(job.clientId ?? '') ?? null,
      assessed: assessed[job.id] ?? 0,
    }));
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
    // `resource` has read the job in this transaction already; this only narrows the types.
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

/** The job types a new job may have, from the published catalogue; for members who may create a job (`job.create`). */
export const listJobTypes = mcpTool(
  'job.create',
  async () => listJobTypesResult(offeredJobTypes(await getCatalogue().getPublishedCatalogue())),
  {
    name: 'list_job_types',
    input: listJobTypesInput,
    output: listJobTypesOutput,
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
);

/**
 * Creates a job after a preview (AIV-P1-230, `job.create`), as Add a job does, through the jobs contract: stage
 * "defining rubric", no scoring guide yet, audited `via: connector` with the assistant's name. The guide is drafted after
 * the response (`draftRubric`); no tool approves it: a person does, in Credalent (ADR-014).
 */
export const createJobDraft = mcpWriteTool(
  'job.create',
  {
    preview: async (ctx, input) =>
      createJobDraftResult(await getTranslations(defaultLocale, defaultTimeZone), origin(), await shownJob(ctx, input)),
    apply: async (ctx, input, client) => {
      const shown = await shownJob(ctx, input);
      const workspace = await getWorkspaces().getWorkspace(ctx);
      if (!workspace) throw new ForbiddenError();
      const job = await getJobs().createJob(
        ctx,
        {
          title: input.title,
          jobType: input.jobTypeId,
          description: input.description,
          team: input.team ?? null,
          location: input.location ?? null,
          clientId: input.clientId ?? null,
          // From the workspace, never the input, as Add a job.
          synthetic: workspace.synthetic,
        },
        { client, tool: 'create_job_draft' },
      );
      // After the response, so the call stays inside Claude's 10-second limit.
      after(() => draftRubric(ctx.userId, ctx.workspaceId, job));
      return createJobDraftResult(await getTranslations(defaultLocale, defaultTimeZone), origin(), {
        ...shown,
        id: job.id,
      });
    },
  },
  {
    name: 'create_job_draft',
    input: createJobDraftInput,
    output: createJobDraftOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
);

/** The job as the preview shows it: a job type the catalogue offers, a client of the workspace's not archived. */
async function shownJob(ctx: WorkspaceContext, input: z.output<typeof createJobDraftInput>) {
  const catalogue = await getCatalogue().getPublishedCatalogue();
  if (!offeredJobTypes(catalogue).some((type) => type.key === input.jobTypeId))
    throw new McpRefusal('mcp.jobDraft.jobType');
  const client = input.clientId
    ? (await getWorkspaces().listClients(ctx)).find((c) => c.id === input.clientId && !c.archivedAt)
    : null;
  if (client === undefined) throw new McpRefusal('mcp.jobDraft.client');
  return {
    title: input.title.trim(),
    jobType: jobTypeLabel(catalogue, input.jobTypeId),
    team: input.team?.trim() ?? null,
    location: input.location?.trim() ?? null,
    client: client?.name ?? null,
  };
}

/**
 * Drafts the new job's scoring guide from its description (AIV-P1-008) and saves it as version 1, a draft, for the
 * recruiter to edit and approve in Credalent. A person who saved a guide meanwhile keeps theirs. It runs after the
 * response, so it first reads the job back: a confirm whose transaction rolled back spends no AI tokens.
 */
// shortcut: a failed draft (model outage, token budget) leaves the job with no guide, and the scoring guide page cannot
// start one from nothing (its editor opens an existing version); retry the draft or let the editor start empty when a
// pilot job meets it.
async function draftRubric(userId: string, workspaceId: string, job: Job) {
  try {
    const saved = await getWorkspaces().withWorkspace({ userId }, workspaceId, (ctx) => getJobs().getJob(ctx, job.id));
    if (!saved) return;
    const catalogue = await getCatalogue().getPublishedCatalogue();
    const { title, jobType, description } = job;
    const { competencies } = await getCompetencyDrafting().draftCompetencies(
      workspaceId,
      { jobType, title, description },
      catalogue,
    );
    if (competencies.length === 0) return;
    await getWorkspaces().withWorkspace({ userId }, workspaceId, async (ctx) => {
      if ((await getJobs().listRubricVersions(ctx, job.id))?.length) return;
      await getJobs().saveRubric(ctx, job.id, {
        successStatement: '',
        // The drafted competencies only: the suggestions are left out (no one here keeps or drops them), so the weights
        // are rebalanced to total 100. The recruiter adds more on the scoring guide page.
        competencies: rebalanceWeights(
          competencies.map(({ name, evidenceExpected, weightPercent, levelNeeded, type, origin: from }) => ({
            name,
            evidenceExpected,
            weightPercent,
            levelNeeded,
            type,
            origin: from,
          })),
        ),
      });
    });
  } catch (error) {
    // The name only: a draft's error could repeat the description (AGENTS.md 1.2).
    log.warn({ area: 'mcp', 'error.type': error instanceof Error ? error.name : 'unknown' }, 'rubric draft failed');
  }
}
