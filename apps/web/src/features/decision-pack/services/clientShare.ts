'use server';

import { PackError } from '@credalent/decisions';
import { log } from '@credalent/observability';
import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { forbidden, notFound, unstable_rethrow } from 'next/navigation';
import { z } from 'zod';
import { getDecisions } from '@/server/decisions';
import { env } from '@/server/env';
import { getNotifications, senderFor } from '@/server/notifications';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { clientViewOf, shareInputSchema, sharePath, type ShareResult } from '../domain/pack.ts';
import { previewIn } from './loadPack.ts';

const failed = (message: string, error: unknown) =>
  log.error({ area: 'decisions', 'error.type': error instanceof Error ? error.name : 'unknown' }, message);

/**
 * "Send link" in "Share pack" (AIV-P2-013, AIV-P1-218), only from the person's confirm in the preview: the pack as
 * "Preview the client view" shows it, with its recorded decisions, is stored with one new link per recipient (1 to 10),
 * each recipient's email is queued in the same transaction, and the decisions module audits each share last: all of
 * them or none. With sending off here (OUTBOUND) nothing is queued and each link is returned once to copy. Admins and recruiters on the job (the module's `pack.prepare`); anyone else gets the 403 page.
 * The token reaches the browser only in that answer; never a log (AGENTS.md 1.2).
 */
export async function shareWithClient(input: unknown): Promise<ShareResult> {
  const parsed = shareInputSchema.safeParse(input);
  if (!parsed.success) return { status: 'error', error: 'invalid' };
  const { jobId, packId, recipients } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace(async (ctx): Promise<ShareResult | 'notFound'> => {
      const preview = await previewIn(ctx, jobId, packId);
      if (preview === 'notFound') return 'notFound';
      const { accent } = await getWorkspaces().getBranding(ctx);
      const email = getNotifications();
      const sender = email && (await senderFor(ctx));
      const { links } = await getDecisions().sharePack(
        ctx,
        {
          packId,
          recipients: recipients.map(({ name, email: address }) => ({
            name,
            email: address,
            view: clientViewOf(preview, name, accent),
          })),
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
                  data: {
                    jobTitle: preview.job,
                    count: preview.members.length,
                    competencies: preview.competencies?.length ?? 0,
                    expiresAt: share.expiresAt,
                    link: `${email.origin}${sharePath(linkToken)}`,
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
      if (error.code === 'pack_not_found') notFound();
      if (error.code === 'raw_data_in_view') return { status: 'error', error: 'rawData' };
    }
    failed('pack share failed', error);
    return { status: 'error', error: 'failed' };
  }
  if (!result) forbidden();
  if (result.value === 'notFound') notFound();
  log.info({ area: 'decisions', packId, count: recipients.length }, 'pack shared');
  revalidatePath(`/app/jobs/${jobId}/packs/${packId}`);
  return result.value;
}

const revokeInput = z.strictObject({ jobId: z.uuid(), packId: z.uuid(), shareId: z.uuid() });

/**
 * "Revoke link" (AIV-P2-013): the link opens nothing from now on, audited by the decisions module. Access as
 * `shareWithClient`. False when it did not go through.
 */
export async function revokeClientLink(input: unknown): Promise<boolean> {
  const parsed = revokeInput.safeParse(input);
  if (!parsed.success) return false;
  const { jobId, packId, shareId } = parsed.data;
  let result;
  try {
    result = await inActiveWorkspace((ctx) => getDecisions().revokeShare(ctx, shareId));
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ForbiddenError) forbidden();
    if (error instanceof PackError) notFound();
    failed('client link revoke failed', error);
    return false;
  }
  if (!result) forbidden();
  revalidatePath(`/app/jobs/${jobId}/packs/${packId}`);
  return true;
}
