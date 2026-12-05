import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError } from '@credalent/workspaces';
import { getIntake } from '@/server/intake';
import { getJobs } from '@/server/jobs';
import { mcpOrigin as origin, mcpTool } from '@/server/mcp';
import { cvUploadLinkInput, cvUploadLinkOutput, cvUploadLinkResult } from '../domain/tools';

// MCP tools (AIV-P1-231): every export here is one tool (entry-point architecture test).

/**
 * A one-time link to Credalent's CV upload page for a job (`file.upload` on the stored job, ADR-021 point 1): CVs never
 * pass through the chat. It changes no hiring state, so it has no preview; the CVs are added on the page, under their
 * own confirmation.
 */
export const getCvUploadLink = mcpTool(
  'file.upload',
  async (ctx, { jobId }) => {
    const job = await getJobs().getJob(ctx, jobId);
    // `resource` has read the job in this transaction already; this only narrows the type.
    if (!job) throw new ForbiddenError();
    const { token, expiresAt } = await getIntake().issueUploadLink(ctx, job.id);
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return cvUploadLinkResult(t, origin(), job.title, token, expiresAt);
  },
  {
    name: 'get_cv_upload_link',
    input: cvUploadLinkInput,
    output: cvUploadLinkOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    // The stored job and its client, read in the member's scope: an ungranted job reads as none and is refused.
    resource: async (ctx, { jobId }) => {
      const job = await getJobs().getJob(ctx, jobId);
      if (!job) throw new ForbiddenError();
      return { jobId: job.id, clientId: job.clientId };
    },
  },
);
