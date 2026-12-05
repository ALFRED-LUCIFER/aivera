import { claimGroups, EvidenceError, followUpPolicy } from '@credalent/evidence';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { ForbiddenError, type WorkspaceContext } from '@credalent/workspaces';
import type { z } from 'zod';
import { profileHref } from '@/features/evidence-profile/domain/profile';
import {
  composeMessage,
  sendsTemplateUnedited,
  templateAsk,
  type MessageText,
} from '@/features/evidence-requests/domain/request';
import { getEvidence } from '@/server/evidence';
import { getIntake } from '@/server/intake';
import { getJobs } from '@/server/jobs';
import { McpRefusal, mcpOrigin as origin, mcpWriteTool } from '@/server/mcp';
import { requestEmail } from '@/server/evidenceRequestEmail';
import { getNotifications, senderFor } from '@/server/notifications';
import { getCandidates } from '@/server/people';
import { getWorkspaces } from '@/server/workspace';
import { requestEvidenceInput, requestEvidenceOutput, requestEvidenceResult } from '../domain/evidenceRequest';
import type { McpClient } from '../domain/tools';

// request_evidence (AIV-P1-235): the app's "Request evidence" and its send (AIV-P1-038, AIV-P1-039) from ChatGPT or
// Claude, through the evidence module's own path: the candidate's open draft or a new one (`createDraftRequest`, naming
// their open claims, as in the app), its message drafted by the model, and `sendRequests` on the confirm. Every export
// here is one tool (entry-point architecture test).

type Input = z.output<typeof requestEvidenceInput>;
const TOOL = 'request_evidence';
// Words joined as the app's preview joins them (use-intl's `format.list`, the same locale).
const list = (items: string[], type: 'conjunction' | 'disjunction') =>
  new Intl.ListFormat('en-AE', { type }).format(items);

/**
 * The request as it will be sent, prepared once: sending on and an email on file, the candidate on the job, and the
 * draft's message: its saved one, else the model's (saved on it, audited `evidence_request.edited` with `via: connector`,
 * never the text), so the confirm sends exactly what the preview showed. A message that is still the template's ask
 * (no model, or a saved greeting-only edit) is never sent (AIV-P1-039): it refuses and points to Credalent.
 */
// shortcut: the model is asked inside the tool's transaction, holding one pooled connection for its few seconds (the
// app drafts with none open, AIV-P1-169); draft after a first commit if pilot traffic exhausts the pool.
async function prepared(ctx: WorkspaceContext, { candidateId, jobId }: Input, client: McpClient) {
  const t = await getTranslations(defaultLocale, defaultTimeZone);
  const link = `${origin()}${profileHref(candidateId, jobId)}`;
  const applicant = (await getIntake().listApplicationsForJob(ctx, jobId)).find((a) => a.personId === candidateId);
  if (!applicant) throw new McpRefusal('mcp.notOnJob');
  const candidate = applicant.displayName ?? t('mcp.unnamed');
  const email = getNotifications();
  const person = await getCandidates().getPerson(ctx, candidateId);
  // SAFETY: with sending off (OUTBOUND) the app would hand back the candidate's portal link; it never enters the chat.
  if (!email || !person?.emails[0]) throw new McpRefusal('mcp.evidenceRequest.emailOff', { link });
  const job = await getJobs().getJob(ctx, jobId);
  if (!job) throw new ForbiddenError();
  let request;
  try {
    request =
      (await getEvidence().getOpenRequest(ctx, candidateId, jobId)) ??
      (await getEvidence().createDraftRequest(ctx, { candidateId, jobId }));
  } catch (error) {
    if (error instanceof EvidenceError && error.code === 'nothing_to_request')
      throw new McpRefusal('mcp.evidenceRequest.nothing', { candidate });
    throw error;
  }
  if (request.status !== 'draft') throw new McpRefusal('mcp.evidenceRequest.alreadySent', { candidate, link });
  const claims = claimGroups(request.items).map((group) => group.claim);
  const listedProfile = request.listedProfile !== null;
  const confirmLogin = !!request.loginSourceId;
  const text: MessageText = (key, values) => t(`evidenceRequests.message.${key}`, values);
  // The saved message, else the model's around the house template, else the template (as the app's preview composes it).
  const drafted =
    request.message === null && (await getEvidence().draftRequestMessage((work) => work(ctx), request.id));
  const message = composeMessage(
    text,
    list,
    { name: applicant.displayName, jobTitle: job.title },
    {
      requestId: request.id,
      saved: request.message,
      claims,
      drafted: drafted ? drafted.drafted : null,
      listedProfile,
      confirmLogin,
    },
  );
  // SAFETY: the app's own rule (AIV-P1-039): a message still holding the template's ask quotes each claim as recorded,
  // maybe from interview notes, and is never sent as it stands, saved or not.
  if (sendsTemplateUnedited(message, templateAsk(text, job.title, claims)))
    throw new McpRefusal('mcp.evidenceRequest.unedited', { link });
  if (request.message === null)
    await getEvidence().saveRequestMessage(ctx, request.id, message, { client, tool: TOOL });
  const policy = followUpPolicy(await getWorkspaces().getSettings(ctx));
  const shown = { candidate, title: job.title, claims, listedProfile, confirmLogin, message, policy, link };
  return { t, shown, request, person, job, email, address: person.emails[0] };
}

/**
 * Previews an evidence request and sends it only on a confirm (AIV-P1-235, `candidate.create`: admins and recruiters).
 * The preview sends nothing and issues no portal link; the confirm sends through `sendRequests` as the app's send does:
 * the email queued in the transaction, the workspace's follow-ups, audited `evidence_request.sent` with `via: connector`
 * last. The confirmation is bound to the saved message, so a message edited in Credalent meanwhile sends nothing.
 */
export const requestEvidence = mcpWriteTool(
  'candidate.create',
  {
    preview: async (ctx, input, client) => {
      const { t, shown } = await prepared(ctx, input, client);
      return requestEvidenceResult(t, shown);
    },
    apply: async (ctx, input, client) => {
      const { t, shown, request, person, job, email, address } = await prepared(ctx, input, client);
      try {
        await getEvidence().sendRequests(ctx, [
          {
            requestId: request.id,
            message: shown.message,
            followUp: true,
            channel: 'email',
            queueEmail: requestEmail(ctx, email, await senderFor(ctx), {
              address,
              candidateId: person.id,
              jobTitle: job.title,
              message: shown.message,
            }),
            connector: { client, tool: TOOL },
          },
        ]);
      } catch (error) {
        // Two sends racing for one draft: the second finds it sent and sends nothing.
        if (error instanceof EvidenceError && error.code === 'request_status')
          throw new McpRefusal('mcp.evidenceRequest.alreadySent', { candidate: shown.candidate, link: shown.link });
        throw error;
      }
      return requestEvidenceResult(t, shown, true);
    },
  },
  {
    name: TOOL,
    input: requestEvidenceInput,
    output: requestEvidenceOutput,
    // The preview saves a draft in Credalent (as the app's "Request evidence" does); what waits is the email.
    confirmLine: 'mcp.confirm.nothingSent',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    // The stored job, read in the member's scope: an ungranted job reads as none and is refused.
    resource: async (ctx, { jobId }) => {
      const job = await getJobs().getJob(ctx, jobId);
      if (!job) throw new ForbiddenError();
      return { jobId: job.id, clientId: job.clientId };
    },
    // SAFETY: bound to the message the preview saved: an edit in Credalent after the preview makes the confirm stale.
    confirms: async (input, ctx) => ({
      ...input,
      message: (await getEvidence().getOpenRequest(ctx, input.candidateId, input.jobId))?.message ?? null,
    }),
  },
);
