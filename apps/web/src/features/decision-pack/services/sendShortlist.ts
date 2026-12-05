'use server';

import { PackError, UNDO_MS } from '@credalent/decisions';
import { defaultLocale, defaultTimeZone, getTranslations } from '@credalent/i18n';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { getIdentity } from '@/server/auth';
import { getDecisions } from '@/server/decisions';
import { env } from '@/server/env';
import { getNotifications, senderFor } from '@/server/notifications';
import { clientName, getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { getJobs } from '@/server/jobs';
import { clientViewOf, sharePath } from '../domain/pack.ts';
import { answerByChoices, sendShortlistSchema, simpleViewOf, type SendResult } from '../domain/send.ts';
import { previewIn } from './loadPack.ts';
import { shortlistIn } from './loadSendShortlist.ts';

const failed = (message: string, error: unknown) =>
  log.error({ area: 'decisions', 'error.type': error instanceof Error ? error.name : 'unknown' }, message);

/**
 * "Send to Huda" (AIV-P1-268), the only thing that shares: in one transaction, a pack of the ticked people (in rank
 * order, as the ranking has them now), the note, and one link per recipient whose view is the pack's preview with
 * Simple mode's figures, the answer-by day and the recruiter. Each email is queued not before the end of "Undo send";
 * the decisions module audits `pack.shared` last. All or nothing. With sending off here (OUTBOUND) nothing is queued,
 * no reminder is kept, and each link is returned once to copy. Admins and recruiters on the job (`pack.prepare`);
 * anyone else gets the 403 page. The token reaches the browser only in that answer; never a log (AGENTS.md 1.2).
 */
export async function sendShortlist(input: unknown): Promise<SendResult> {
  const parsed = sendShortlistSchema.safeParse(input);
  if (!parsed.success) return { status: 'error', error: 'invalid' };
  const { jobId, candidateIds, recipients, answerBy, remind, note } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace(async (ctx): Promise<SendResult | 'notFound'> => {
      // Only the days the page offers: in the workspace's calendar, from today.
      if (!answerByChoices(new Date(), defaultTimeZone).includes(answerBy))
        return { status: 'error', error: 'invalid' };
      const header = await getJobs().getJobHeader(ctx, jobId);
      if (!header) return 'notFound';
      // The ranking now, so the order and the figures are the server's, never the browser's.
      const { rows: ranked, applicants } = await shortlistIn(ctx, jobId);
      const members = ranked.filter((r) => candidateIds.includes(r.candidateId));
      if (members.length !== new Set(candidateIds).size) return { status: 'error', error: 'invalid' };
      const t = await getTranslations(defaultLocale, defaultTimeZone);
      const agencyClient = await clientName(ctx, header.job.clientId);
      const client = agencyClient ?? recipients[0]?.name ?? '';
      const decisions = getDecisions();
      const { packId } = await decisions.createPack(ctx, {
        jobId,
        name: t('decisionPack.send.packName', { client, date: new Date() }),
        members: members.map((m) => ({ candidateId: m.candidateId })),
        reason: t('decisionPack.send.reason'),
      });
      if (note) await decisions.setPackNote(ctx, packId, note);
      const preview = await previewIn(ctx, jobId, packId);
      if (preview === 'notFound') return 'notFound';
      const { accent } = await getWorkspaces().getBranding(ctx);
      const me = await getIdentity().getUser(ctx.userId, ctx);
      const simple = simpleViewOf(
        {
          client: agencyClient,
          answerBy,
          // The display name only: an address would make the view unshareable (`raw_data_in_view`).
          recruiter: me?.displayName ?? '',
          applicants,
          location: header.job.location,
        },
        members,
      );
      const email = getNotifications();
      const sender = email && (await senderFor(ctx));
      const { links } = await decisions.sharePack(
        ctx,
        {
          packId,
          recipients: recipients.map(({ name, email: address }) => ({
            name,
            email: address,
            view: { ...clientViewOf(preview, name, accent), simple },
          })),
          answerBy,
          // A reminder follows its email: with sending off there is none to follow.
          remind: remind && email !== null,
        },
        email && sender
          ? async (share, linkToken) => {
              await email.notifications.queueEmail(
                { tx: ctx.tx, workspaceId: ctx.workspaceId },
                {
                  template: 'pack-shared',
                  to: share.clientEmail,
                  causedBy: share.id,
                  sender,
                  notBefore: new Date(share.sharedAt.getTime() + UNDO_MS),
                  data: {
                    jobTitle: preview.job,
                    count: preview.members.length,
                    competencies: preview.competencies?.length ?? 0,
                    expiresAt: share.expiresAt,
                    link: `${email.origin}${sharePath(linkToken)}`,
                    answerBy,
                  },
                },
              );
            }
          : undefined,
      );
      return email
        ? { status: 'sent' }
        : {
            status: 'linked',
            links: links.map((l) => ({ client: l.clientName, url: `${env().AUTH_URL ?? ''}${sharePath(l.token)}` })),
          };
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError) {
      if (error.code === 'job_not_found') notFound();
      if (error.code === 'raw_data_in_view') return { status: 'error', error: 'rawData' };
    }
    failed('shortlist send failed', error);
    return { status: 'error', error: 'failed' };
  }
  if (!result) forbidden();
  if (result.value === 'notFound') notFound();
  if (result.value.status !== 'error') {
    log.info({ area: 'decisions', jobId, count: recipients.length }, 'shortlist sent');
    revalidatePath(`/app/jobs/${jobId}/pack`);
  }
  return result.value;
}

const undoInput = z.strictObject({ jobId: z.uuid(), packId: z.uuid() });

/**
 * "Undo send" (AIV-P1-268): within its 30 seconds, every link of the send is revoked and its emails are cancelled
 * before they leave, audited `pack.share_undone` last, in one transaction. `expired` once the window has passed or an
 * email already left: nothing changes, and the page offers "Revoke link". Access as `sendShortlist`.
 */
export async function undoSend(input: unknown): Promise<'undone' | 'expired' | 'failed'> {
  const parsed = undoInput.safeParse(input);
  if (!parsed.success) return 'failed';
  const { jobId, packId } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace(async (ctx) => {
      const email = getNotifications();
      await getDecisions().undoSend(
        ctx,
        packId,
        email
          ? (shareId) => email.notifications.cancelQueued({ tx: ctx.tx, workspaceId: ctx.workspaceId }, shareId)
          : undefined,
      );
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError) {
      if (error.code === 'undo_expired') return 'expired';
      notFound();
    }
    failed('shortlist undo failed', error);
    return 'failed';
  }
  if (!result) forbidden();
  revalidatePath(`/app/jobs/${jobId}/pack`);
  return 'undone';
}
