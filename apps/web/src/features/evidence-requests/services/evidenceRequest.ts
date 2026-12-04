'use server';

import {
  claimGroups,
  EvidenceError,
  portalPath,
  REISSUABLE,
  type QueueRequestEmail,
  type RequestSend,
} from '@credalent/evidence';
import type { Sender } from '@credalent/notifications';
import type { WorkspaceContext } from '@credalent/workspaces';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { getEvidence } from '@/server/evidence';
import { getJobs } from '@/server/jobs';
import { getNotifications, senderFor } from '@/server/notifications';
import { getCandidates } from '@/server/people';
import { inActiveWorkspace, workspaceAction } from '@/server/workspace';
import {
  openInput,
  reissueInput,
  saveInput,
  sendInput,
  sendsTemplateUnedited,
  templateAsk,
  type MessageText,
  type OpenOutcome,
  type ReissueOutcome,
  type ResendOutcome,
  type SaveOutcome,
  type SendInput,
  type SendOutcome,
} from '../domain/request.ts';

const failed = (area: string, error: unknown) =>
  // The name only: an error's detail could repeat a claim or the message (AGENTS.md 1.2).
  log.warn({ area: 'evidence-requests', 'error.type': error instanceof Error ? error.name : 'unknown' }, area);

/**
 * "Request evidence" (AIV-P1-038): the candidate's open request for the job, or a new draft naming only their open
 * claims and, when their CV lists a GitHub profile Credalent could not read, a listed-profile item (AIV-P1-210), with
 * its message drafted by the model (or the template). The evidence module authorises it (admins and
 * recruiters; anyone else gets the 403 page) and audits a new draft. Nothing is sent or queued: sending is a person's
 * confirm (AIV-P1-039).
 */
// The draft commits (with its audit entry last) before the model is asked, in a transaction of its own, so a slow model
// never holds the new row's unique-index entry or delays the audit write.
// shortcut: the model call (up to 30 s, twice on a rejected answer) still holds a connection for its transaction, as
// the suggested questions' does; move it to a worker if pilot recruiters wait on it or it starves the pool.
export async function openEvidenceRequest(input: unknown): Promise<OpenOutcome> {
  const parsed = openInput.safeParse(input);
  if (!parsed.success) notFound();
  const { candidateId, jobId } = parsed.data;
  try {
    const evidence = getEvidence();
    const opened = await inActiveWorkspace(
      async (ctx) =>
        (await evidence.getOpenRequest(ctx, candidateId, jobId)) ??
        (await evidence.createDraftRequest(ctx, { candidateId, jobId })),
    );
    if (!opened) forbidden();
    const { status, sentChannel, id: requestId } = opened.value;
    if (status !== 'draft')
      // A copied link still waiting for the candidate can be replaced (AIV-P1-204); anything else was sent already.
      return sentChannel === 'link' && REISSUABLE.includes(status)
        ? { status: 'linkSent', requestId }
        : { status: 'alreadySent' };
    const result = await inActiveWorkspace(async (ctx): Promise<OpenOutcome> => {
      const { request, drafted } = await evidence.draftRequestMessage(ctx, requestId);
      const claims = claimGroups(request.items).map((group) => group.claim);
      const listedProfile = request.listedProfile !== null;
      return {
        status: 'ready',
        draft: { requestId: request.id, saved: request.message, claims, drafted, listedProfile },
      };
    });
    if (!result) forbidden();
    return result.value;
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof EvidenceError && error.code === 'nothing_to_request') return { status: 'nothing' };
    failed('evidence request draft failed', error);
    return { status: 'failed' };
  }
}

/** A person's edit of the draft's message, saved on the draft and audited by the evidence module; nothing is sent. */
export async function saveEvidenceRequestMessage(input: unknown): Promise<SaveOutcome> {
  const parsed = saveInput.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    const result = await inActiveWorkspace((ctx) =>
      getEvidence().saveRequestMessage(ctx, parsed.data.requestId, parsed.data.message),
    );
    if (!result) forbidden();
    return { ok: true };
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    failed('evidence request edit failed', error);
    return { ok: false };
  }
}

/**
 * The candidate's evidence request email for the request being sent, to `to`, with the message the person confirmed,
 * queued in the action's transaction (AIV-P1-039, and again on "Send again", AIV-P1-170).
 */
const requestEmail =
  (
    ctx: WorkspaceContext,
    email: NonNullable<ReturnType<typeof getNotifications>>,
    sender: Sender,
    to: { address: string; candidateId: string; jobTitle: string; message: string },
  ): QueueRequestEmail =>
  ({ request, portalToken }) =>
    email.notifications.queueEmail(
      { tx: ctx.tx, workspaceId: ctx.workspaceId },
      {
        template: 'evidence-request',
        to: to.address,
        causedBy: request.id,
        sender,
        data: {
          jobTitle: to.jobTitle,
          message: to.message,
          link: `${email.origin}${portalPath(portalToken)}`,
          deleteUrl: email.notifications.deleteUrl(ctx.workspaceId, to.candidateId),
        },
      },
    );

/** Thrown inside the send's transaction, so a refusal of any one request rolls back every request sent before it. */
class Refused extends Error {
  readonly outcome: Exclude<SendOutcome['status'], 'sent' | 'linked'>;
  constructor(outcome: Refused['outcome']) {
    super(outcome);
    this.outcome = outcome;
  }
}

const send = workspaceAction(
  'candidate.create',
  async (ctx, { requests, followUp }: SendInput): Promise<SendOutcome> => {
    const email = getNotifications();
    // Sending is off here (OUTBOUND, AIV-P1-165): one request is created and its link returned for the person to send
    // themselves (AIV-P1-204); the bulk preview stays disabled, so a bulk send here is refused.
    if (!email && requests.length !== 1) throw new Refused('failed');
    // The same strings the preview composed the template from, so the server sees what the person saw.
    const t = await getTranslations(defaultLocale, defaultTimeZone);
    const text: MessageText = (key, values) => t(`evidenceRequests.message.${key}`, values);
    const sender = await senderFor(ctx);
    const sends: RequestSend[] = [];
    for (const { requestId, message, withoutListedProfile = false } of requests) {
      const request = await getEvidence().getRequest(ctx, requestId);
      if (!request) throw new Refused('failed');
      if (request.status !== 'draft') throw new Refused('alreadySent');
      const job = await getJobs().getJob(ctx, request.jobId);
      const person = await getCandidates().getPerson(ctx, request.candidateId);
      if (!job || !person) throw new Refused('failed');
      // SAFETY: the template quotes each claim as recorded (recruiter wording, maybe interview notes): never sent as it stands.
      const claims = claimGroups(request.items).map((group) => group.claim);
      if (sendsTemplateUnedited(message, templateAsk(text, job.title, claims))) throw new Refused('unedited');
      if (!email) {
        sends.push({ requestId, message, followUp, withoutListedProfile, channel: 'link' });
        continue;
      }
      // shortcut: the first email on record; let the recruiter choose when a pilot candidate has several.
      const to = person.emails[0];
      if (!to) throw new Refused('noEmail');
      sends.push({
        requestId,
        message,
        followUp,
        withoutListedProfile,
        channel: 'email',
        queueEmail: requestEmail(ctx, email, sender, {
          address: to,
          candidateId: person.id,
          jobTitle: job.title,
          message,
        }),
      });
    }
    // One call, so every audit entry comes after every request's writes (AGENTS.md 3.6).
    const sent = await getEvidence().sendRequests(ctx, sends);
    const [linked] = sent;
    // The token leaves the server once, in this answer to the person who sent it; never logged (AGENTS.md 1.2).
    if (!email && linked)
      return { status: 'linked', path: portalPath(linked.portalToken), message: requests[0]?.message ?? '' };
    return { status: 'sent', count: requests.length };
  },
  { input: sendInput },
);

/**
 * "Send request" / "Send N requests" (AIV-P1-039), only from a person's confirm in the preview (AGENTS.md 1.5): each
 * draft is sent with the message shown, its email queued through the outbox in the same transaction, and audited by the
 * evidence module. All or none: one refusal sends nothing. A draft already sent (a double click, a retry) is never sent
 * again. Admins and recruiters; anyone else gets the 403 page and nothing is queued. With sending off (AIV-P1-204) the
 * one draft is created as sent by the person, nothing is queued, and its link is returned once to copy.
 */
export async function sendEvidenceRequests(input: SendInput): Promise<SendOutcome> {
  try {
    return await send(input);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof Refused) return { status: error.outcome };
    if (error instanceof ForbiddenError) forbidden();
    // Two sends racing for one draft: the second finds it sent and sends nothing.
    if (error instanceof EvidenceError && error.code === 'request_status') return { status: 'alreadySent' };
    failed('evidence request send failed', error);
    return { status: 'failed' };
  }
}

const reissue = workspaceAction(
  'candidate.create',
  async (ctx, { requestId }: { requestId: string }): Promise<ReissueOutcome> => {
    const { request, portalToken } = await getEvidence().reissuePortalLink(ctx, requestId);
    return { status: 'linked', path: portalPath(portalToken), message: request.message ?? '' };
  },
  { input: reissueInput },
);

/**
 * "Make a new link" (AIV-P1-204), only from a person's confirm: a copied-link request still waiting gets a new link,
 * shown once; the old one opens nothing. Audited by the evidence module. Admins and recruiters; anyone else gets the
 * 403 page. Another workspace's request, an emailed one or a racing second press changes nothing.
 */
export async function reissueEvidenceRequestLink(input: { requestId: string }): Promise<ReissueOutcome> {
  try {
    return await reissue(input);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    failed('evidence request link reissue failed', error);
    return { status: 'failed' };
  }
}

const resend = workspaceAction(
  'candidate.create',
  async (ctx, { requestId }: { requestId: string }): Promise<ResendOutcome> => {
    const email = getNotifications();
    // Sending is off here (OUTBOUND): no email was sent, so none can be sent again.
    if (!email) return { status: 'failed' };
    const request = await getEvidence().getRequest(ctx, requestId);
    if (!request?.message) return { status: 'failed' };
    const job = await getJobs().getJob(ctx, request.jobId);
    const person = await getCandidates().getPerson(ctx, request.candidateId);
    if (!job || !person) return { status: 'failed' };
    // shortcut: the first email on record, as the first send; let the recruiter choose another once a pilot candidate
    // has several (AIV-P1-170 "Not in this ticket").
    const address = person.emails[0];
    if (!address) return { status: 'noEmail' };
    await getEvidence().resendRequest(
      ctx,
      requestId,
      requestEmail(ctx, email, await senderFor(ctx), {
        address,
        candidateId: person.id,
        jobTitle: job.title,
        message: request.message,
      }),
    );
    return { status: 'sent' };
  },
  { input: reissueInput },
);

/**
 * "Send again" on My desk (AIV-P1-170), only from a person's confirm in its preview (AGENTS.md 1.5): a sent request
 * whose email was not delivered gets one new email with the message it was sent with and a new link, and is no longer
 * "Not delivered". Audited by the evidence module. Admins and recruiters; anyone else gets the 403 page and nothing is
 * queued. A second press (a double click) or a request no longer undelivered sends nothing.
 */
export async function resendEvidenceRequest(input: { requestId: string }): Promise<ResendOutcome> {
  try {
    return await resend(input);
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof EvidenceError && error.code === 'request_status') return { status: 'alreadySent' };
    failed('evidence request resend failed', error);
    return { status: 'failed' };
  }
}
