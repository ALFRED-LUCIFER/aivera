import { PackError, type ClientResponse } from '@credalent/decisions';
import { ForbiddenError } from '@credalent/workspaces';
import { headers } from 'next/headers';
import { z } from 'zod';
import { getIdentity } from '@/server/auth';
import { getClientShares, getDecisions } from '@/server/decisions';
import { getJobs } from '@/server/jobs';
import { outboundOn } from '@/server/notifications';
import { publicEntry } from '@/server/publicEntry';
import { windowLimiter } from '@/server/rateLimit';
import { getWorkspaces, inActiveWorkspace } from '@/server/workspace';
import { clientViewFrom, type ClientLinks, type ClientView, type ShareDates } from '../domain/pack.ts';

const isId = (id: string) => z.uuid().safeParse(id).success;

/**
 * The pack's client links for its page (AIV-P2-013), with the workspace's link length and who the email is from; null
 * for a reader who may not share (hiring owners), with no workspace, or for a pack outside the member's reach.
 */
export async function loadClientLinks(jobId: string, packId: string): Promise<ClientLinks | null> {
  if (!isId(jobId) || !isId(packId)) return null;
  try {
    const result = await inActiveWorkspace(async (ctx) => {
      // Caught here: inActiveWorkspace would turn a refusal into the 403 page, and a hiring owner may read the pack.
      const links = await getDecisions()
        .listShares(ctx, packId)
        .catch((error: unknown) => (error instanceof ForbiddenError ? null : Promise.reject(error)));
      if (!links) return null;
      const user = await getIdentity().getUser(ctx.userId, ctx);
      const days = (await getWorkspaces().getSettings(ctx)).clientShareLinkDays;
      // AIV-P1-218: the job's hiring owner is offered as the first recipient. The page renders these links only when
      // `loadPack` found the pack on this job, so the job id from the path is the pack's.
      const ownerId = (await getJobs().getJobHeader(ctx, jobId))?.job.hiringOwnerUserId;
      const owner = ownerId ? await getIdentity().getUser(ownerId) : null;
      return {
        links,
        days,
        expiresAt: new Date(Date.now() + days * 86_400_000),
        outbound: outboundOn(),
        sender: user ? (user.displayName ?? user.email) : '',
        workspace: (await getWorkspaces().getWorkspace(ctx))?.name ?? '',
        // The name only, never the address: it becomes the view's "Prepared for" and the audit note.
        hiringOwner: owner ? { name: owner.displayName ?? '', email: owner.email } : null,
      };
    });
    return result?.value ?? null;
  } catch (error) {
    if (error instanceof PackError) return null;
    throw error;
  }
}

// The client page is public, so each address gets a budget: 60 opens a minute (AIV-P2-013).
const allow = windowLimiter(60, 60_000);

export type ClientShareLoad =
  | {
      status: 'open';
      view: ClientView;
      share: ShareDates;
      /** What the client sent and when (AIV-P2-014); null and empty until then. */
      sent: { respondedAt: Date | null; responses: ClientResponse[] };
      /** The pack is decided: the recipient reviews, with no reply form (AIV-P1-218). */
      decided: boolean;
    }
  | { status: 'expired' | 'revoked' | 'unknown' | 'limited' };

/**
 * The client shortlist page for a link (AIV-P2-013). No session: the token is the only credential, and it opens only its
 * own share's stored view. An expired, revoked or unknown link says only which, with no candidate data.
 */
export const loadClientShare = publicEntry(
  "the link's token is the only credential: it opens only its own share's view, in its own workspace",
  async (token: string): Promise<ClientShareLoad> => {
    // Behind Azure Container Apps' ingress the last X-Forwarded-For entry is the address the ingress saw.
    const forwarded = (await headers()).get('x-forwarded-for');
    if (!allow(forwarded?.split(',').at(-1)?.trim() || 'unknown', Date.now())) return { status: 'limited' };
    const opened = await getClientShares().openShare(token);
    if (opened.status !== 'open') return { status: opened.status };
    return {
      status: 'open',
      view: clientViewFrom(opened.view),
      share: { sharedAt: opened.sharedAt, expiresAt: opened.expiresAt },
      sent: { respondedAt: opened.respondedAt, responses: opened.responses },
      decided: opened.decided,
    };
  },
);
