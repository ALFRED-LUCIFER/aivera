'use server';

import { ForbiddenError } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { getOAuth } from '@/server/oauth';
import { getAudit } from '@/server/operator';
import { workspaceAction } from '@/server/workspace';
import { disconnectInput } from '../domain/connectedApps.ts';

/**
 * "Disconnect" (AIV-P1-228): every member, for their own connections only (`member.self`). Revokes the grant in the
 * request's transaction, so its access token and refresh token stop at once, then audits `connector.grant_revoked`
 * (note `user_revoked`) last. Another person's grant, or one no longer live, is refused with the 403 page and nothing
 * changes.
 */
export const disconnectApp = workspaceAction(
  'member.self',
  async (ctx, { grantId }): Promise<void> => {
    // SAFETY: revokeGrantOf matches the session's own user, so a known id of another person's grant is refused.
    if (!(await getOAuth().revokeGrantOf(ctx.userId, grantId, ctx))) throw new ForbiddenError();
    await getAudit().record(
      { tx: ctx.tx, workspaceId: ctx.workspaceId, actor: { type: 'user', id: ctx.userId } },
      {
        action: 'connector.grant_revoked',
        subject: { type: 'member', id: ctx.userId },
        note: 'user_revoked',
        after: { grantId },
      },
    );
    revalidatePath('/app/account');
  },
  { input: disconnectInput },
);
