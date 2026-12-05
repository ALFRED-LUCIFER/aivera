import { portalPath, type QueueRequestEmail } from '@credalent/evidence';
import type { Sender } from '@credalent/notifications';
import type { WorkspaceContext } from '@credalent/workspaces';
import type { getNotifications } from '@/server/notifications';

/**
 * The candidate's evidence request email for the request being sent, to `to`, with the message the person confirmed,
 * queued in the action's transaction (AIV-P1-039, "Send again" AIV-P1-170, and the assistant's request_evidence,
 * AIV-P1-235). Server only: no 'use server', so it is not a server action of its own.
 */
export const requestEmail =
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
