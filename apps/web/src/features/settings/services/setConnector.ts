'use server';

import { connectorChangeSchema } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { getWorkspaces, workspaceAction } from '@/server/workspace';

/**
 * "Turn on" or "Turn off" ChatGPT and Claude (AIV-P1-227): admins only (`workspace.settings`; anyone else gets the 403
 * page, and the module checks again). The reason is required and is the audit note. Returns whether it is now on.
 */
export const setConnector = workspaceAction(
  'workspace.settings',
  async (ctx, input): Promise<boolean> => {
    const { connectorEnabled } = await getWorkspaces().setConnector(ctx, input);
    revalidatePath('/app/settings/integrations');
    return connectorEnabled;
  },
  { input: connectorChangeSchema },
);
