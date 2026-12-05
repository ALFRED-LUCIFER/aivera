import { randomUUID } from 'node:crypto';
import { UNNAMED_APPLICANT } from '@credalent/candidates';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import { after } from 'next/server';
import { linkCleanCvs } from '@/features/add-applicants/domain/linkCleanCvs';
import { getCvLinkFetcher, getFiles } from '@/server/files';
import { getIntake } from '@/server/intake';
import { getJobs } from '@/server/jobs';
import { McpRefusal, mcpOrigin as origin, mcpTool, mcpWriteTool } from '@/server/mcp';
import { getAudit } from '@/server/operator';
import { getWorkspaces } from '@/server/workspace';
import {
  addCvsFromChatInput,
  addCvsFromChatOutput,
  CHAT_CVS_META,
  chatCvsAdded,
  chatCvsConfirms,
  chatCvsPreview,
  cvKind,
} from '../domain/chatCvs';
import { cvUploadLinkInput, cvUploadLinkOutput, cvUploadLinkResult } from '../domain/tools';

// MCP tools (AIV-P1-231, AIV-P1-232): every export here is one tool (entry-point architecture test).

/** The stored job, read in the member's scope: an ungranted job reads as none and is refused. */
async function storedJob(ctx: WorkspaceContext, jobId: string) {
  const job = await getJobs().getJob(ctx, jobId);
  if (!job) throw new ForbiddenError();
  return job;
}

const jobResource = async (ctx: WorkspaceContext, { jobId }: { jobId: string }) => {
  const job = await storedJob(ctx, jobId);
  return { jobId: job.id, clientId: job.clientId };
};

/**
 * A one-time link to Credalent's CV upload page for a job (`file.upload` on the stored job, ADR-021 point 1): CVs never
 * pass through the chat. It changes no hiring state, so it has no preview; the CVs are added on the page, under their
 * own confirmation.
 */
export const getCvUploadLink = mcpTool(
  'file.upload',
  async (ctx, { jobId }) => {
    const job = await storedJob(ctx, jobId);
    const { token, expiresAt } = await getIntake().issueUploadLink(ctx, job.id);
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    return cvUploadLinkResult(t, origin(), job.title, token, expiresAt);
  },
  {
    name: 'get_cv_upload_link',
    input: cvUploadLinkInput,
    output: cvUploadLinkOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    resource: jobResource,
  },
);

/**
 * CVs attached in ChatGPT (AIV-P1-232, `file.upload` on the stored job), after a preview: each file is fetched
 * server-side behind the files module's SSRF guard, stored in quarantine as a `cv` upload and, once the malware scan
 * settles it clean, linked to the job through `linkCleanCvs` as one confirmed batch, as on the upload page. Declared
 * with `openai/fileParams`, so ChatGPT passes the attached files; its description points Claude to get_cv_upload_link.
 */
export const addCvsFromChat = mcpWriteTool(
  'file.upload',
  {
    preview: async (ctx, { jobId, files }) => {
      const job = await storedJob(ctx, jobId);
      if (!files.some((f) => cvKind(f))) throw new McpRefusal('mcp.chatCvs.none');
      return chatCvsPreview(await getTranslations(defaultLocale, defaultTimeZone), job.title, files);
    },
    apply: async (ctx, { jobId, files }, client) => {
      const job = await storedJob(ctx, jobId);
      const fetchCv = getCvLinkFetcher();
      if (!fetchCv) throw new McpRefusal('mcp.chatCvs.noStorage');
      // In parallel, each within the guard's 10 s; a refused, unreadable or unstorable file is null and the others go on.
      // shortcut: up to 20 files of 10 MB are held in the web replica's memory while the tool's transaction stays open
      // for the fetches (~10 s); move the fetch to a worker job if replicas run short of memory or connections.
      const stored = await Promise.all(
        files
          .filter((f) => cvKind(f))
          .map((f) =>
            fetchCv(ctx.workspaceId, ctx.userId, f.download_url).catch((error: unknown) => {
              // The guard answers null for a refused download; a throw is the storage failing. The type only.
              log.warn(
                { area: 'mcp', 'error.type': error instanceof Error ? error.name : 'unknown' },
                'chat cv not stored',
              );
              return null;
            }),
          ),
      );
      const fileIds = stored.filter((id): id is string => id !== null);
      // ADR-021 point 5: the confirmed write, with its client and tool, in the call's transaction. The batch itself is
      // audited `intake.batch_confirmed` (with the statement's wording key) when it is linked.
      // SAFETY: see "the confirm call is audited" in uploads.test.ts.
      await getAudit().record(
        { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
        {
          action: 'connector.tool_called',
          subject: { type: 'job', id: job.id },
          after: { count: fileIds.length, tool: 'add_cvs_from_chat', client },
        },
      );
      // Only once the audit is written, so a failed entry links nothing; after the response, so the call stays inside
      // the host's time limit while the scan settles.
      // shortcut: a commit that fails after this point still runs the link; rare (the entry is the last write), and the
      // batch keeps its own `intake.batch_confirmed` entry. Check the confirmation was used first if it ever happens.
      const { userId, workspaceId } = ctx;
      if (fileIds.length > 0) after(() => linkWhenScanned(userId, workspaceId, job.id, fileIds));
      return chatCvsAdded(await getTranslations(defaultLocale, defaultTimeZone), job.title, files, fileIds.length);
    },
  },
  {
    name: 'add_cvs_from_chat',
    input: addCvsFromChatInput,
    output: addCvsFromChatOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    meta: CHAT_CVS_META,
    confirms: chatCvsConfirms,
    resource: jobResource,
  },
);

const SCAN_POLL_MS = 5_000;
const SCAN_WAIT_MS = 5 * 60_000;

/**
 * Waits for the stored files' scan, then links the clean ones to the job as one confirmed batch, as the member who
 * confirmed in the chat (`linkCleanCvs` re-reads each file's own record; an infected or rejected one is left out).
 */
// shortcut: waits in the web replica after the response, though the chat already said they are being added. A restart
// within the 5 minutes, a scan still running after them, or a refused batch leaves those files unlinked in quarantine
// (logged as counts; get_job_progress counts only what was linked, so the recruiter sees a lower total and adds them
// again). Move it to a worker job on FileClean.v1 if pilot recruiters meet it.
async function linkWhenScanned(userId: string, workspaceId: string, jobId: string, fileIds: string[]) {
  const inScope = <R>(work: (ctx: WorkspaceContext) => Promise<R>) =>
    getWorkspaces().withWorkspace({ userId }, workspaceId, work);
  try {
    const files = getFiles()?.files;
    if (!files) return;
    const scanning = async () =>
      (await inScope((ctx) => Promise.all(fileIds.map((id) => files.getStatus(ctx, id))))).includes('pending');
    for (const until = Date.now() + SCAN_WAIT_MS; (await scanning()) && Date.now() < until;)
      await new Promise((done) => setTimeout(done, SCAN_POLL_MS));
    await inScope(async (ctx) => {
      const clean = [];
      for (const id of fileIds) if ((await files.findCleanUpload(ctx, id))?.purpose === 'cv') clean.push(id);
      const linked =
        clean.length > 0 &&
        (
          await linkCleanCvs(
            { files, intake: getIntake() },
            ctx,
            // The member confirmed the responsibility statement shown in the chat's preview (AIV-P1-104).
            { jobId, rightToProcessConfirmed: true, source: 'recruiter', fileIds: clean, batchId: randomUUID() },
            {
              displayName: UNNAMED_APPLICANT,
              synthetic: (await getWorkspaces().getWorkspace(ctx))?.synthetic ?? false,
            },
          )
        ).ok;
      const left = linked ? fileIds.length - clean.length : fileIds.length;
      // Counts only (AGENTS.md 1.2).
      if (left > 0) log.warn({ area: 'mcp', 'credalent.mcp.left_out': left }, 'chat cvs not linked');
    });
  } catch (error) {
    // The type and the count only: never a file name, URL or candidate value (AGENTS.md 1.2).
    log.warn(
      {
        area: 'mcp',
        'error.type': error instanceof Error ? error.name : 'unknown',
        'credalent.mcp.left_out': fileIds.length,
      },
      'chat cvs link failed',
    );
  }
}
