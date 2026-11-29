'use server';

import { brandingSchema, type Branding } from '@credalent/workspaces';
import { revalidatePath } from 'next/cache';
import { getCleanFileReader } from '@/server/files';
import { getWorkspaces, workspaceAction } from '@/server/workspace';
import { logoProblem, type LogoProblem } from '../domain/branding.ts';

export type SaveBrandingResult = { ok: true; branding: Branding } | { ok: false; error: LogoProblem };

/**
 * "Save branding" (AIV-P2-077): admins only (`workspace.settings`; anyone else gets the 403 page, and the module checks
 * again). A new logo must be a clean `workspace_logo` file of this workspace whose bytes pass the logo rules, checked
 * here on the stored file as the browser checked it before the upload (AGENTS.md 3.7). The module audits the change.
 */
export const saveBranding = workspaceAction(
  'workspace.settings',
  async (ctx, input): Promise<SaveBrandingResult> => {
    const current = await getWorkspaces().getBranding(ctx);
    if (input.logoFileId && input.logoFileId !== current.logoFileId) {
      const file = await getCleanFileReader()?.(ctx.tx, ctx.workspaceId, input.logoFileId);
      if (!file || typeof file === 'string' || file.purpose !== 'workspace_logo') return { ok: false, error: 'type' };
      const problem = logoProblem(new Uint8Array(file.data), file.contentType);
      if (problem) return { ok: false, error: problem };
    }
    const branding = await getWorkspaces().saveBranding(ctx, input);
    revalidatePath('/app', 'layout');
    return { ok: true, branding };
  },
  { input: brandingSchema },
);
