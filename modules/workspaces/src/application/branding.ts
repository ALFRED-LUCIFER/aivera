import { DEFAULT_ACCENT, parseBranding, type Branding } from '../domain/branding.ts';
import type { Action } from '../domain/permissions.ts';
import { WorkspaceError } from '../domain/workspace.ts';
import type { WorkspaceContext } from './context.ts';
import type { WorkspaceStore } from './workspaces.ts';

export type BrandingPorts<Tx> = {
  storeFor(tx: Tx): WorkspaceStore;
  authorize(ctx: WorkspaceContext<Tx>, action: Action): Promise<void>;
};

async function read(store: WorkspaceStore, workspaceId: string): Promise<Branding> {
  const found = await store.findWorkspace(workspaceId);
  if (!found) throw new WorkspaceError('not_found');
  const stored = await store.readBranding(workspaceId);
  return { name: found.name, accent: stored?.accent ?? DEFAULT_ACCENT, logoFileId: stored?.logoFileId ?? null };
}

/** Workspace branding (AIV-P2-077, ADR-016): the name, logo and accent candidates and hiring owners see. */
export function brandingUseCases<Tx>({ storeFor, authorize }: BrandingPorts<Tx>) {
  return {
    /** Every member: the workspace's name, its logo's file id (null: none) and its accent (`ink` until one is saved). */
    getBranding: (ctx: WorkspaceContext<Tx>) => read(storeFor(ctx.tx), ctx.workspaceId),

    /**
     * Admins only (`workspace.settings`). Validates, saves, and audits `workspace.settings_changed` with each changed
     * key's old and new value, last. The caller has checked the logo file is the workspace's clean logo.
     */
    async saveBranding(ctx: WorkspaceContext<Tx>, input: Branding): Promise<Branding> {
      await authorize(ctx, 'workspace.settings');
      const next = parseBranding(input);
      const store = storeFor(ctx.tx);
      // Serialises concurrent saves, so the audit entry records a true "before".
      await store.lockWorkspace(ctx.workspaceId);
      const current = await read(store, ctx.workspaceId);
      const changed = (Object.keys(next) as (keyof Branding)[]).filter((k) => next[k] !== current[k]);
      if (changed.length === 0) return current;
      const only = (b: Branding) => Object.fromEntries(changed.map((k) => [k, b[k]]));
      await store.writeBranding(ctx.workspaceId, next, ctx.userId);
      await store.audit(ctx.workspaceId, ctx.userId, {
        action: 'workspace.settings_changed',
        subject: { type: 'workspace', id: ctx.workspaceId },
        before: only(current),
        after: only(next),
      });
      return next;
    },
  };
}
