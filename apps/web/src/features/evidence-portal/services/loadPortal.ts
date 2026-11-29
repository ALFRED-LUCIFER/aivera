import { z } from 'zod';
import { getEvidence } from '@/server/evidence';
import { getPortal } from '@/server/portal';
import { inActiveWorkspace } from '@/server/workspace';
import type { PortalView } from '@credalent/evidence';
import { portalToken, type PortalLoad } from '../domain/portal.ts';
import { portalAllowed } from './limit.ts';

/**
 * The portal page for a link (AIV-P1-041): its request's items and saved answers; the first view of a sent request
 * records it as opened. A malformed, unknown or expired token, or a request no longer waiting, is `gone`, with nothing
 * about which.
 */
export async function loadPortal(token: string): Promise<PortalLoad> {
  if (!(await portalAllowed())) return { status: 'limited' };
  // shortcut: a link already answered shows the "expired" message, not the thank-you; show that if candidates ask.
  const parsed = portalToken.safeParse(token);
  const page = parsed.success ? await getPortal().openPortal(parsed.data) : null;
  return page ? { status: 'open', page } : { status: 'gone' };
}

const isId = (id: string) => z.uuid().safeParse(id).success;

/**
 * "See what Sara will see" (AIV-P1-038): the portal page for the job's request as the candidate will see it, with no
 * answers. The evidence module authorises reading the request (admins and recruiters; anyone else gets the 403 page);
 * the job layout has already refused a member the job is not granted to. Records no outcome. 'notFound' for a request
 * of another job or workspace, or a malformed id; null with no workspace.
 */
export async function loadPortalPreview(jobId: string, requestId: string): Promise<PortalView | 'notFound' | null> {
  if (!isId(jobId) || !isId(requestId)) return 'notFound';
  const result = await inActiveWorkspace(async (ctx) => {
    const request = await getEvidence().getRequest(ctx, requestId);
    return request?.jobId === jobId ? getPortal().previewOf(ctx.tx, request) : 'notFound';
  });
  return result?.value ?? null;
}
